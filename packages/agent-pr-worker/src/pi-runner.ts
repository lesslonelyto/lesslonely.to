import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context"
import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai"
import {
  createRegistry,
  defineExtension,
  Harness,
  hook,
  MemoryStorage,
  ToolTask,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable"
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools"
import { CodemodeSandbox } from "@earendil-works/pi-codemode"
import { openBunSqliteStorage, redactSecrets } from "@agent-engine/core"
import {
  buildSanitizedSubprocessEnv,
  type AgentExecutionContext,
  type AgentRunner,
} from "./worker.ts"

export type PiDurableCodingRunnerOptions = {
  /** Authenticated `@earendil-works/pi-ai` `Models` instance (reuses Courage's existing auth.json / API keys). */
  readonly models: Models
  readonly provider: string
  readonly modelId: string
  readonly reasoning?: ModelThinkingLevel
  /** Optional directory where each coding run's durable SQLite transcript & checkpoints are stored. */
  readonly transcriptsDir?: string
  /** Maximum tool rounds per coding attempt (default 25). */
  readonly maxTurns?: number
  /** Hard wall-clock timeout per coding attempt in ms (default 8 minutes). */
  readonly timeoutMs?: number
  /** Secrets redacted from all tool outputs before the model sees them. */
  readonly knownSecrets?: readonly string[]
}

const BLOCKED_BASH_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp
  readonly reason: string
}> = [
  {
    pattern: /\bgit\b[^\n]*\bpush\b/,
    reason:
      "git push is blocked inside coding worktrees; the PR worker handles branch lifecycle and safety gates.",
  },
  {
    pattern: /\bgh\s+pr\s+(?:create|merge)\b/,
    reason:
      "gh pr create/merge is blocked inside coding worktrees; the PR worker opens Draft PRs after verification.",
  },
  {
    pattern: /\bgh\s+api\b[^\n]*\/(?:pulls\/\d+\/merge|merges)\b/,
    reason: "Merging PRs via GitHub API is not allowed.",
  },
  {
    pattern: /\bgit\b[^\n]*\bremote\s+(?:set-url|add|remove)\b/,
    reason: "Modifying git remotes is not allowed inside coding worktrees.",
  },
  {
    pattern: /\/proc\/(?:self|\d+)\/environ\b/,
    reason: "Reading process environment from /proc is blocked.",
  },
  {
    pattern: /--(?:no|disable(?:-[a-z0-9]+)*)-sandbox\b/i,
    reason: "Disabling browser sandboxes is not allowed.",
  },
]

/** Checks whether a shell command violates worktree coding guardrails before execution. */
export function getBlockedBashCommand(command: string): string | undefined {
  for (const rule of BLOCKED_BASH_PATTERNS) {
    if (rule.pattern.test(command)) return rule.reason
  }
  return undefined
}

function resolveRealOrAncestor(p: string): string {
  let cur = resolve(p)
  const trailing: string[] = []
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) break
    trailing.unshift(cur.slice(parent.length).replace(/^\/+/, ""))
    cur = parent
  }
  const realBase = existsSync(cur) ? realpathSync(cur) : cur
  return trailing.length > 0 ? join(realBase, ...trailing) : realBase
}

/**
 * Verifies a tool path resolves strictly inside `worktreePath`, following symlinks on both the
 * worktree root and the target (or its nearest existing ancestor) so symlinks cannot escape.
 */
export function isPathInsideWorktree(
  worktreePath: string,
  targetPath: string
): boolean {
  const realRoot = existsSync(worktreePath)
    ? realpathSync(worktreePath)
    : resolve(worktreePath)
  const candidate = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(realRoot, targetPath)
  const realCandidate = resolveRealOrAncestor(candidate)
  const rel = relative(realRoot, realCandidate)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function redactToolResult(
  result: ToolExecutionResult,
  secrets: readonly string[]
): ToolExecutionResult {
  const redactValue = (val: unknown): unknown => {
    if (typeof val === "string") return redactSecrets(val, secrets)
    if (Array.isArray(val)) return val.map(redactValue)
    if (val && typeof val === "object") {
      return Object.fromEntries(
        Object.entries(val).map(([k, v]) => [
          redactSecrets(k, secrets),
          redactValue(v),
        ])
      )
    }
    return val
  }
  const output = result.output?.map((block) =>
    block.type === "text"
      ? { ...block, text: redactSecrets(block.text, secrets) }
      : block
  )
  const structuredOutput =
    result.structuredOutput === undefined
      ? undefined
      : (redactValue(result.structuredOutput) as NonNullable<
          ToolExecutionResult["structuredOutput"]
        >)
  return {
    ...result,
    ...(output ? { output } : {}),
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
  }
}

function buildCodingPrompt(ctx: AgentExecutionContext): string {
  const { job, failureContext } = ctx
  const parts = [
    `Implement this task cleanly in the current isolated git worktree:`,
    `Title: ${job.title}`,
    `Instructions:\n${job.instructions}`,
    `Rules:`,
    `- Work strictly inside this repository worktree. Make minimal, clean, idiomatic changes.`,
    `- Prefer \`codemode\` to batch multi-file reads, searches, or edits in a single QuickJS script (calling \`tools.read\`, \`tools.write\`, \`tools.edit\`, \`tools.bash\`) so you save turns and tokens.`,
    `- Do NOT run git push, do NOT create PRs, and do NOT modify git remotes (the worker verifies and commits for you).`,
    `- Run relevant checks/formatters if helpful, then reply with a concise plain-English summary of what you changed.`,
  ]

  if (failureContext) {
    parts.push(
      `\nPrevious verification failed (self-heal attempt ${failureContext.attempt}, category=${failureContext.category}):`,
      `Command: ${failureContext.command} (exit=${failureContext.exitCode})`,
      `Output:\n${failureContext.output.slice(-2_500)}`,
      failureContext.currentDiff
        ? `Current diff stat:\n${failureContext.currentDiff}`
        : "",
      `Diagnose the root cause, fix the code cleanly inside this worktree, and summarize what you fixed.`
    )
  }
  return parts.filter(Boolean).join("\n")
}

function extractFinalAssistantText(
  messages: readonly { role: string; content: unknown }[]
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.role !== "assistant") continue
    if (typeof msg.content === "string" && msg.content.trim())
      return msg.content.trim()
    if (Array.isArray(msg.content)) {
      const text = msg.content
        .filter(
          (b): b is { type: "text"; text: string } =>
            typeof b === "object" &&
            b !== null &&
            (b as { type?: unknown }).type === "text" &&
            typeof (b as { text?: unknown }).text === "string"
        )
        .map((b) => b.text)
        .join("\n")
        .trim()
      if (text) return text
    }
  }
  return ""
}

/**
 * Native `@earendil-works/pi-durable` + `@earendil-works/pi-ai` coding runner:
 * - Reuses Courage's existing authenticated `Models` (no external `codex` CLI binary or second OAuth login).
 * - Runs `@earendil-works/pi-durable/tools` (`read`, `write`, `edit`, `bash`) inside `NodeExecutionEnv({ cwd })`.
 * - Enforces worktree path containment, command blocks (`git push`, `gh pr merge`), secret redaction, and `renice -n 10`.
 * - Persists durable SQLite transcripts when `transcriptsDir` is provided.
 */
export function createPiDurableCodingRunner(
  options: PiDurableCodingRunnerOptions
): AgentRunner {
  const maxTurns = Math.max(1, Math.min(60, options.maxTurns ?? 25))
  const timeoutMs = options.timeoutMs ?? 8 * 60_000
  const knownSecrets = options.knownSecrets ?? []

  return async (ctx: AgentExecutionContext) => {
    const worktreeRoot = resolve(ctx.worktreePath)
    const isolatedHome = mkdtempSync(join(tmpdir(), "courage-pi-home-"))
    const sanitizedEnv = buildSanitizedSubprocessEnv({ isolatedHome })

    const codingExtension = defineExtension({
      name: "pr-worker-coding",
      tools: [
        createReadTool(),
        createWriteTool(),
        createEditTool(),
        createBashTool({
          commandPrefix: "renice -n 10 -p $$ >/dev/null 2>&1 || true",
          prepare: (execution) => {
            execution.cwd = worktreeRoot
            execution.env = sanitizedEnv
            execution.inheritEnv = false
          },
        }),
      ],
      hooks: [
        hook(ToolTask, {
          beforeTool: (call) => {
            if (
              call.name === "read" ||
              call.name === "write" ||
              call.name === "edit"
            ) {
              const targetPath =
                typeof call.arguments.path === "string"
                  ? call.arguments.path
                  : ""
              if (
                targetPath &&
                !isPathInsideWorktree(worktreeRoot, targetPath)
              ) {
                return {
                  block: `Path '${targetPath}' escapes the isolated worktree. Only files inside the worktree may be accessed.`,
                }
              }
            }
            if (call.name === "bash") {
              const command =
                typeof call.arguments.command === "string"
                  ? call.arguments.command
                  : ""
              const blocked = getBlockedBashCommand(command)
              if (blocked) {
                return { block: blocked }
              }
            }
            return undefined
          },
          afterTool: (_call, result) => redactToolResult(result, knownSecrets),
        }),
      ],
    })

    const sandbox = new CodemodeSandbox({
      timeoutMs: Math.min(120_000, timeoutMs),
    })
    const registry = createRegistry()
    registry.install(codingExtension)
    registry.install(
      createCodemodeExtension({
        sandbox,
        inlineBudget: 2_000,
        models: false,
      })
    )

    let sqliteClose: (() => Promise<void>) | undefined
    let storage:
      | MemoryStorage
      | Awaited<ReturnType<typeof openBunSqliteStorage>>["storage"]
    if (options.transcriptsDir) {
      await mkdir(options.transcriptsDir, { recursive: true, mode: 0o700 })
      const attemptNum = ctx.failureContext?.attempt ?? 0
      const dbFile = join(
        options.transcriptsDir,
        `${ctx.job.id}-run-${attemptNum}.sqlite`
      )
      const opened = await openBunSqliteStorage(dbFile)
      storage = opened.storage
      sqliteClose = () => opened.database.close()
    } else {
      storage = new MemoryStorage()
    }

    const runCtx = withAbortSignal(
      AbortSignal.timeout(timeoutMs),
      BACKGROUND_CONTEXT
    )
    const harness = await Harness.open(
      storage,
      {
        models: options.models,
        registry,
        env: ({ cwd }) =>
          new NodeExecutionEnv({
            cwd: cwd ?? worktreeRoot,
            shellEnv: sanitizedEnv,
          }),
      },
      BACKGROUND_CONTEXT
    )

    try {
      const conversation = await harness.root(BACKGROUND_CONTEXT, {
        agent: {
          model: { provider: options.provider, modelId: options.modelId },
          thinkingLevel: options.reasoning ?? "medium",
          cwd: worktreeRoot,
          maxTurns,
          instructions: [
            "You are Courage's coding worker running inside an isolated git worktree.",
            "Use codemode (preferred for multi-file inspection, searching, and batched edits) alongside read, write, edit, and bash to apply minimal clean changes and verify them locally.",
            "Never run git push, never open PRs, and never touch files outside this worktree.",
          ].join("\n"),
        },
      })

      const submission = await conversation.submit(
        { type: "input", content: buildCodingPrompt(ctx) },
        runCtx
      )
      const settled = await submission.wait(runCtx)
      const view = await conversation.context(BACKGROUND_CONTEXT)
      const text = extractFinalAssistantText(view.messages)

      if (settled.status !== "done" && !text) {
        throw new Error(
          `Pi coding run did not complete cleanly (status=${settled.status}).`
        )
      }

      return {
        summary: redactSecrets(
          text || "Applied changes via native Pi durable runner.",
          knownSecrets
        ).slice(0, 600),
      }
    } finally {
      await harness.close(BACKGROUND_CONTEXT).catch(() => {})
      await sandbox.close().catch(() => {})
      await sqliteClose?.().catch(() => {})
      rmSync(isolatedHome, { recursive: true, force: true })
    }
  }
}
