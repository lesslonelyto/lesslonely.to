import { randomUUID } from "node:crypto"
import { existsSync, readdirSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { redactSecrets, type SqliteDatabase } from "@agent-engine/core"

export type PrWorkerMode = "dry_run" | "draft_pr"
export type PrJobStatus = "queued" | "running" | "completed" | "failed"
export type FailureCategory =
  | "missing_deps"
  | "formatting"
  | "lint_or_typecheck"
  | "tests"
  | "timeout"
  | "unknown"

export type PrJobAttempt = {
  readonly attempt: number
  readonly phase: "setup" | "agent" | "verify" | "self_heal"
  readonly ok: boolean
  readonly diagnosis?: string
  readonly action?: string
  readonly outputTail?: string
  readonly at: number
}

export type FailureContext = {
  readonly attempt: number
  readonly category: FailureCategory
  readonly command: string
  readonly exitCode: number
  readonly output: string
  readonly currentDiff: string
}

export type PrJobInput = {
  readonly title: string
  readonly instructions: string
  readonly requestedBy: string
  readonly sourceId?: string
  readonly sourceUrl?: string
}

export type PrJobRecord = {
  readonly id: string
  readonly title: string
  readonly instructions: string
  readonly slug: string
  readonly branchName: string
  readonly baseBranch: string
  readonly mode: PrWorkerMode
  readonly status: PrJobStatus
  readonly requestedBy: string
  readonly sourceId: string | null
  readonly sourceUrl: string | null
  readonly agentSummary: string | null
  readonly diffStat: string | null
  readonly verificationPassed: boolean
  readonly verificationOutput: string | null
  readonly prUrl: string | null
  readonly previewUrl: string | null
  readonly error: string | null
  readonly attempts: readonly PrJobAttempt[]
  readonly createdAt: number
  readonly startedAt: number | null
  readonly finishedAt: number | null
}

type PrJobRow = {
  id: string
  title: string
  instructions: string
  slug: string
  branch_name: string
  base_branch: string
  mode: PrWorkerMode
  status: PrJobStatus
  requested_by: string
  source_id: string | null
  source_url: string | null
  agent_summary: string | null
  diff_stat: string | null
  verification_passed: number
  verification_output: string | null
  pr_url: string | null
  preview_url: string | null
  error: string | null
  attempts_json?: string | null
  created_at: number
  started_at: number | null
  finished_at: number | null
}

export type AgentExecutionContext = {
  readonly worktreePath: string
  readonly job: PrJobRecord
  /** Present during bounded self-healing retries when verification failed. */
  readonly failureContext?: FailureContext
}

export type AgentRunner = (
  ctx: AgentExecutionContext
) => Promise<{ readonly summary: string }>

export type WorktreePrWorkerOptions = {
  readonly db: SqliteDatabase
  /** Absolute path to the local git repository checkout (never mutated directly — only isolated worktrees are created). */
  readonly repoPath: string
  /** Absolute directory outside `repoPath` where isolated temporary worktrees are created. */
  readonly worktreesDir: string
  /** Target base branch for new worktrees & Draft PRs (default `"staging"`). */
  readonly baseBranch?: string
  /** Fallback ref used ONLY in `dry_run` mode when `baseBranch` does not exist yet (default `"HEAD"`). */
  readonly dryRunFallbackRef?: string
  /** Safety switch: `dry_run` NEVER pushes or opens PRs; `draft_pr` pushes `courage/*` and opens a Draft PR targeting `baseBranch`. */
  readonly mode?: PrWorkerMode
  /** Refuses opening Draft PRs targeting `main`/`master` unless explicitly overridden (default false). */
  readonly allowMainTarget?: boolean
  /**
   * Dependency bootstrap command run inside each fresh worktree before agent/verify
   * (e.g. `["bun", "install", "--frozen-lockfile"]`). If omitted, auto-detects `bun.lock` when `node_modules` is absent.
   */
  readonly setupCommand?: readonly string[]
  /** Timeout for `setupCommand` in ms (default 3 minutes). */
  readonly setupTimeoutMs?: number
  /** Verification command run inside the worktree (e.g. `["bun", "run", "check:all"]`). */
  readonly verifyCommand?: readonly string[]
  /** Timeout for `verifyCommand` in ms (default 5 minutes). */
  readonly verifyTimeoutMs?: number
  /** Maximum bounded self-healing attempts when verification fails (default 2, hard-capped at 3). */
  readonly maxFixAttempts?: number
  /** Optional coding agent executed inside the isolated worktree (omit for verification-only dry runs). */
  readonly agentRunner?: AgentRunner
  /** Keep the local git branch after `dry_run` completes so a human can inspect it (default false: cleans up branch if no changes). */
  readonly keepEmptyDryRunBranch?: boolean
  readonly knownSecrets?: readonly string[]
  /** Optional live progress callback so chat UIs can edit one status bubble in place. */
  readonly onProgress?: (job: PrJobRecord, message: string) => Promise<void>
  readonly onJobFinished?: (job: PrJobRecord) => Promise<void>
  readonly now?: () => number
}

export type CommandResult = {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

const SENSITIVE_SUBPROCESS_ENV_RE =
  /(?:API_KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|WEBHOOK|CREDENTIAL|AUTH|PRIVATE_KEY|COOKIE)/i

/**
 * Builds a least-privilege environment for worktree subprocesses (`setupCommand`, `verifyCommand`, coding bash):
 * strips all bot/Notion/WAHA/DB/LLM secrets by default so agent-modified tests or scripts can never read host secrets.
 */
export function buildSanitizedSubprocessEnv(
  options: {
    readonly allowGitHubToken?: boolean
    readonly isolatedHome?: string
  } = {}
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (
      options.allowGitHubToken &&
      (k === "GH_TOKEN" || k === "GITHUB_TOKEN")
    ) {
      out[k] = v
      continue
    }
    if (SENSITIVE_SUBPROCESS_ENV_RE.test(k)) continue
    // Git hooks export GIT_DIR and GIT_INDEX_FILE, which would point our Git commands at the wrong repository.
    if (k.startsWith("GIT_")) continue
    out[k] = v
  }
  if (options.isolatedHome) {
    out.HOME = options.isolatedHome
  }
  out.CI = "1"
  out.GIT_TERMINAL_PROMPT = "0"
  out.TERM = "dumb"
  return out
}

export async function runSubprocess(
  cmd: readonly string[],
  options: {
    readonly cwd: string
    readonly timeoutMs?: number
    readonly env?: Record<string, string | undefined>
  }
): Promise<CommandResult> {
  const proc = Bun.spawn([...cmd], {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: options.env ?? buildSanitizedSubprocessEnv(),
  })
  let timedOut = false
  let killTimer: ReturnType<typeof setTimeout> | null = null
  const timer =
    options.timeoutMs && options.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          try {
            proc.kill("SIGTERM")
          } catch {
            // ignore
          }
          killTimer = setTimeout(() => {
            try {
              proc.kill("SIGKILL")
            } catch {
              // ignore
            }
          }, 2_000)
        }, options.timeoutMs)
      : null

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { exitCode: timedOut ? 124 : exitCode, stdout, stderr, timedOut }
  } finally {
    if (timer) clearTimeout(timer)
    if (killTimer) clearTimeout(killTimer)
  }
}

export function slugifyBranchPart(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  return slug || "change"
}

export function classifyVerificationFailure(
  exitCode: number,
  output: string,
  timedOut: boolean
): FailureCategory {
  if (timedOut || exitCode === 124) return "timeout"
  if (
    exitCode === 127 ||
    /command not found|Cannot find module|Cannot find package|ERR_MODULE_NOT_FOUND|ENOENT.*node_modules/i.test(
      output
    )
  ) {
    return "missing_deps"
  }
  if (/prettier|Code style issues found/i.test(output)) return "formatting"
  if (/eslint|error TS\d+|typecheck/i.test(output)) return "lint_or_typecheck"
  if (/AssertionError|expect\(|FAIL\b|tests? failed/i.test(output))
    return "tests"
  return "unknown"
}

function parseAttempts(raw: string | null | undefined): PrJobAttempt[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as PrJobAttempt[]) : []
  } catch {
    return []
  }
}

function mapRow(row: PrJobRow): PrJobRecord {
  return {
    id: row.id,
    title: row.title,
    instructions: row.instructions,
    slug: row.slug,
    branchName: row.branch_name,
    baseBranch: row.base_branch,
    mode: row.mode,
    status: row.status,
    requestedBy: row.requested_by,
    sourceId: row.source_id,
    sourceUrl: row.source_url,
    agentSummary: row.agent_summary,
    diffStat: row.diff_stat,
    verificationPassed: row.verification_passed === 1,
    verificationOutput: row.verification_output,
    prUrl: row.pr_url,
    previewUrl: row.preview_url,
    error: row.error,
    attempts: parseAttempts(row.attempts_json),
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }
}

/**
 * Creates a coding-agent runner backed by the local `codex exec` CLI restricted to the isolated worktree.
 * Automatically switches to a targeted root-cause self-healing prompt when `failureContext` is supplied.
 */
export function createCodexExecRunner(
  options: {
    readonly codexBin?: string
    readonly model?: string
    readonly timeoutMs?: number
    readonly knownSecrets?: readonly string[]
  } = {}
): AgentRunner {
  const bin = options.codexBin ?? "codex"
  const timeoutMs = options.timeoutMs ?? 8 * 60_000
  const knownSecrets = options.knownSecrets ?? []

  return async ({ worktreePath, job, failureContext }) => {
    const prompt = failureContext
      ? [
          `Self-heal attempt #${failureContext.attempt} for task: ${job.title}`,
          `Verification command failed: ${failureContext.command} (exit=${failureContext.exitCode}, category=${failureContext.category})`,
          `Error output:\n${failureContext.output}`,
          failureContext.currentDiff
            ? `Current diff:\n${failureContext.currentDiff}`
            : "",
          "Constraints:",
          "- Diagnose the root cause and fix it cleanly inside this git worktree.",
          "- NEVER disable, skip, or weaken tests, lint rules, or type checks to make verification pass.",
          "- Do NOT run git push, deploy commands, or database migrations.",
          "- End with a 1-2 sentence summary of what failed and how you fixed it.",
        ]
          .filter(Boolean)
          .join("\n\n")
      : [
          `Task: ${job.title}`,
          job.instructions ? `Details:\n${job.instructions}` : "",
          "Constraints:",
          "- Work strictly inside this git worktree directory.",
          "- Follow the repository's AGENTS.md and existing code conventions.",
          "- Do NOT run git push, deploy commands, or database migrations.",
          "- Keep the change minimal, well-tested, and focused solely on the request.",
        ]
          .filter(Boolean)
          .join("\n\n")

    const cmd = [
      bin,
      "exec",
      "--full-auto",
      "--sandbox",
      "workspace-write",
      ...(options.model ? ["-m", options.model] : []),
      prompt,
    ]
    const res = await runSubprocess(cmd, { cwd: worktreePath, timeoutMs })
    const combined = redactSecrets(
      `${res.stdout}\n${res.stderr}`.trim(),
      knownSecrets
    )
    if (res.exitCode !== 0) {
      throw new Error(
        `codex exec failed (exit=${res.exitCode}): ${combined.slice(-600)}`
      )
    }
    return {
      summary: combined.slice(-800) || "Codex completed changes in worktree.",
    }
  }
}

/**
 * Generic, SQLite-backed isolated git-worktree PR worker with bounded self-healing:
 * - Never touches the operator's main repository working tree.
 * - Bootstraps dependencies inside fresh worktrees (`setupCommand` or auto-detected `bun.lock`).
 * - Classifies verification failures and runs bounded self-healing retries (`maxFixAttempts`, capped at 3)
 *   recording every attempt in SQLite for full auditability.
 * - `dry_run` (default) NEVER runs `git push` or creates a remote PR.
 * - `draft_pr` refuses `main`/`master` targets by default and opens a Draft PR targeting `baseBranch`.
 */
export class WorktreePrWorker {
  readonly mode: PrWorkerMode
  readonly baseBranch: string
  private readonly repoPath: string
  private readonly worktreesDir: string
  private readonly dryRunFallbackRef: string
  private readonly setupCommand?: readonly string[]
  private readonly setupTimeoutMs: number
  private readonly verifyCommand: readonly string[]
  private readonly verifyTimeoutMs: number
  private readonly maxFixAttempts: number
  private readonly agentRunner?: AgentRunner
  private readonly keepEmptyDryRunBranch: boolean
  private readonly knownSecrets: readonly string[]
  private readonly onProgress?: (
    job: PrJobRecord,
    message: string
  ) => Promise<void>
  private readonly onJobFinished?: (job: PrJobRecord) => Promise<void>
  private readonly now: () => number
  private drainPromise: Promise<void> | null = null

  private constructor(
    private readonly db: SqliteDatabase,
    options: WorktreePrWorkerOptions
  ) {
    this.mode = options.mode ?? "dry_run"
    this.baseBranch = (options.baseBranch ?? "staging").trim()
    if (
      this.mode === "draft_pr" &&
      !options.allowMainTarget &&
      /^(?:main|master)$/i.test(this.baseBranch)
    ) {
      throw new Error(
        `Refusing draft_pr mode targeting '${this.baseBranch}'. Target a non-production branch (e.g. 'staging') or explicitly set allowMainTarget: true.`
      )
    }
    this.repoPath = resolve(options.repoPath)
    this.worktreesDir = resolve(options.worktreesDir)
    this.dryRunFallbackRef = options.dryRunFallbackRef?.trim() || "HEAD"
    this.setupCommand = options.setupCommand
    this.setupTimeoutMs = options.setupTimeoutMs ?? 3 * 60_000
    this.verifyCommand = options.verifyCommand ?? []
    this.verifyTimeoutMs = options.verifyTimeoutMs ?? 5 * 60_000
    this.maxFixAttempts = Math.max(0, Math.min(3, options.maxFixAttempts ?? 2))
    this.agentRunner = options.agentRunner
    this.keepEmptyDryRunBranch = options.keepEmptyDryRunBranch === true
    this.knownSecrets = options.knownSecrets ?? []
    this.onProgress = options.onProgress
    this.onJobFinished = options.onJobFinished
    this.now = options.now ?? Date.now
  }

  static async open(
    options: WorktreePrWorkerOptions
  ): Promise<WorktreePrWorker> {
    await options.db.exec(`
      CREATE TABLE IF NOT EXISTS pr_worker_jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        instructions TEXT NOT NULL,
        slug TEXT NOT NULL,
        branch_name TEXT NOT NULL,
        base_branch TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('dry_run', 'draft_pr')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        requested_by TEXT NOT NULL,
        source_id TEXT,
        source_url TEXT,
        agent_summary TEXT,
        diff_stat TEXT,
        verification_passed INTEGER NOT NULL DEFAULT 0,
        verification_output TEXT,
        pr_url TEXT,
        preview_url TEXT,
        error TEXT,
        attempts_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pr_worker_jobs_status ON pr_worker_jobs(status, created_at);
    `)
    // Forward-safe migration for existing databases created before `attempts_json` was added
    const cols = await options.db.all<{ name: string }>(
      "PRAGMA table_info(pr_worker_jobs)"
    )
    if (!cols.some((c) => c.name === "attempts_json")) {
      await options.db.exec(
        "ALTER TABLE pr_worker_jobs ADD COLUMN attempts_json TEXT NOT NULL DEFAULT '[]';"
      )
    }
    return new WorktreePrWorker(options.db, options)
  }

  /** Marks any jobs stranded in `running` across a restart as `failed` so the queue never wedges. */
  async recoverInterrupted(): Promise<number> {
    return this.db.runCounted(
      `UPDATE pr_worker_jobs
       SET status = 'failed', error = 'Interrupted by process restart while running.', finished_at = ?
       WHERE status = 'running'`,
      this.now()
    )
  }

  async enqueue(
    input: PrJobInput,
    options: { readonly startBackground?: boolean } = {}
  ): Promise<PrJobRecord> {
    const id = `job_${randomUUID().slice(0, 10)}`
    const slug = slugifyBranchPart(input.title)
    const branchName = `courage/${slug}-${id.slice(-4)}`
    const now = this.now()

    await this.db.run(
      `INSERT INTO pr_worker_jobs (
        id, title, instructions, slug, branch_name, base_branch, mode, status,
        requested_by, source_id, source_url, attempts_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, '[]', ?)`,
      id,
      input.title.trim().slice(0, 200),
      input.instructions.trim().slice(0, 4_000),
      slug,
      branchName,
      this.baseBranch,
      this.mode,
      input.requestedBy,
      input.sourceId ?? null,
      input.sourceUrl ?? null,
      now
    )

    const job = (await this.getById(id))!
    if (options.startBackground !== false) {
      void this.drainQueue()
    }
    return job
  }

  /** Re-enqueues a previous job with optional human guidance or prior failure context. */
  async retry(
    jobId: string,
    options: {
      readonly requestedBy: string
      readonly guidance?: string
      readonly startBackground?: boolean
    }
  ): Promise<PrJobRecord> {
    const prior = await this.getById(jobId)
    if (!prior) throw new Error(`PR worker job '${jobId}' not found.`)
    const extra = [
      prior.instructions,
      prior.error
        ? `Prior attempt (${prior.id}) failed with: ${prior.error.slice(0, 500)}`
        : "",
      options.guidance?.trim()
        ? `Additional guidance from ${options.requestedBy}: ${options.guidance.trim()}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
    return this.enqueue(
      {
        title: prior.title,
        instructions: extra,
        requestedBy: options.requestedBy,
        sourceId: prior.sourceId ?? undefined,
        sourceUrl: prior.sourceUrl ?? undefined,
      },
      { startBackground: options.startBackground }
    )
  }

  async getById(id: string): Promise<PrJobRecord | null> {
    const row = await this.db.get<PrJobRow>(
      "SELECT * FROM pr_worker_jobs WHERE id = ?",
      id
    )
    return row ? mapRow(row) : null
  }

  async listRecent(limit = 10): Promise<PrJobRecord[]> {
    const rows = await this.db.all<PrJobRow>(
      "SELECT * FROM pr_worker_jobs ORDER BY created_at DESC LIMIT ?",
      Math.max(1, Math.min(50, limit))
    )
    return rows.map(mapRow)
  }

  /** Drains all queued jobs sequentially in a single-flight loop. */
  drainQueue(): Promise<void> {
    if (this.drainPromise) return this.drainPromise
    this.drainPromise = this.runDrainLoop().finally(() => {
      this.drainPromise = null
    })
    return this.drainPromise
  }

  private async runDrainLoop(): Promise<void> {
    while (true) {
      const next = await this.db.get<PrJobRow>(
        "SELECT * FROM pr_worker_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1"
      )
      if (!next) return
      const claimed = await this.db.runCounted(
        "UPDATE pr_worker_jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'",
        this.now(),
        next.id
      )
      if (claimed === 0) continue
      const job = (await this.getById(next.id))!
      const finished = await this.executeJob(job)
      if (this.onJobFinished) {
        try {
          await this.onJobFinished(finished)
        } catch (err) {
          console.error(
            `[pr-worker] onJobFinished failed for ${finished.id}:`,
            err
          )
        }
      }
    }
  }

  private async resolveBaseRef(): Promise<string> {
    const checkLocal = await runSubprocess(
      ["git", "rev-parse", "--verify", "--quiet", this.baseBranch],
      {
        cwd: this.repoPath,
      }
    )
    if (checkLocal.exitCode === 0) return this.baseBranch

    const checkOrigin = await runSubprocess(
      ["git", "rev-parse", "--verify", "--quiet", `origin/${this.baseBranch}`],
      {
        cwd: this.repoPath,
      }
    )
    if (checkOrigin.exitCode === 0) return `origin/${this.baseBranch}`

    if (this.mode === "dry_run") {
      return this.dryRunFallbackRef
    }
    throw new Error(
      `Base branch '${this.baseBranch}' does not exist locally or on origin.`
    )
  }

  /**
   * Copy-on-write clones existing `node_modules` (root + workspace packages) from the main checkout into
   * the isolated worktree without modifying the main checkout. Handles Bun lockfile version skew cleanly.
   */
  private async cloneLocalNodeModules(
    worktreePath: string
  ): Promise<{ ok: boolean; copied: number; error?: string }> {
    const candidates: string[] = []
    if (existsSync(join(this.repoPath, "node_modules")))
      candidates.push("node_modules")
    for (const parent of ["apps", "packages"]) {
      const parentDir = join(this.repoPath, parent)
      if (!existsSync(parentDir)) continue
      for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const rel = join(parent, entry.name, "node_modules")
        if (existsSync(join(this.repoPath, rel))) candidates.push(rel)
      }
    }
    if (candidates.length === 0)
      return {
        ok: false,
        copied: 0,
        error: "Main checkout has no node_modules to clone.",
      }

    const cpFlags = process.platform === "darwin" ? ["-c", "-R"] : ["-R"]
    let copied = 0
    for (const rel of candidates) {
      const src = join(this.repoPath, rel)
      const dst = join(worktreePath, rel)
      if (existsSync(dst)) await rm(dst, { recursive: true, force: true })
      const res = await runSubprocess(["cp", ...cpFlags, src, dst], {
        cwd: this.repoPath,
        timeoutMs: 60_000,
      })
      if (res.exitCode !== 0) {
        // Fallback without -c if filesystem does not support APFS clones
        const fallback = await runSubprocess(["cp", "-R", src, dst], {
          cwd: this.repoPath,
          timeoutMs: 90_000,
        })
        if (fallback.exitCode !== 0) {
          return {
            ok: false,
            copied,
            error: (fallback.stderr || fallback.stdout).trim().slice(0, 300),
          }
        }
      }
      copied += 1
    }
    return { ok: true, copied }
  }

  private async runDependencySetup(
    worktreePath: string,
    forceRun: boolean
  ): Promise<{ ran: boolean; action: string; ok: boolean; output: string }> {
    if (this.setupCommand && this.setupCommand.length > 0) {
      const res = await runSubprocess(this.setupCommand, {
        cwd: worktreePath,
        timeoutMs: this.setupTimeoutMs,
      })
      const rawOut = `${res.stdout}\n${res.stderr}`.trim()
      const out = redactSecrets(rawOut, this.knownSecrets)
      if (
        res.exitCode !== 0 &&
        /UnknownLockfileVersion|Unknown lockfile version/i.test(rawOut)
      ) {
        const cloned = await this.cloneLocalNodeModules(worktreePath)
        if (cloned.ok) {
          return {
            ran: true,
            action: `cloned ${cloned.copied} local node_modules tree(s) into worktree`,
            ok: true,
            output:
              "Detected Bun lockfile version skew; cloned isolated node_modules from local checkout.",
          }
        }
      }
      return {
        ran: true,
        action: this.setupCommand.join(" "),
        ok: res.exitCode === 0 && !res.timedOut,
        output: out.slice(-1_000),
      }
    }

    // Auto-bootstrap fresh Bun workspaces when bun.lock exists and node_modules is missing
    const hasBunLock =
      existsSync(join(worktreePath, "bun.lock")) ||
      existsSync(join(worktreePath, "bun.lockb"))
    const hasNodeModules = existsSync(join(worktreePath, "node_modules"))
    if (hasBunLock && (!hasNodeModules || forceRun)) {
      const offline = await runSubprocess(
        ["bun", "install", "--frozen-lockfile", "--offline"],
        {
          cwd: worktreePath,
          timeoutMs: this.setupTimeoutMs,
        }
      )
      if (offline.exitCode === 0 && !offline.timedOut) {
        return {
          ran: true,
          action: "bun install --frozen-lockfile --offline",
          ok: true,
          output: redactSecrets(
            `${offline.stdout}\n${offline.stderr}`.trim(),
            this.knownSecrets
          ).slice(-600),
        }
      }
      const offlineErr = `${offline.stdout}\n${offline.stderr}`
      const lockVersionSkew =
        /UnknownLockfileVersion|Unknown lockfile version/i.test(offlineErr)
      if (!lockVersionSkew) {
        const online = await runSubprocess(
          ["bun", "install", "--frozen-lockfile"],
          {
            cwd: worktreePath,
            timeoutMs: this.setupTimeoutMs,
          }
        )
        if (online.exitCode === 0 && !online.timedOut) {
          return {
            ran: true,
            action: "bun install --frozen-lockfile",
            ok: true,
            output: redactSecrets(
              `${online.stdout}\n${online.stderr}`.trim(),
              this.knownSecrets
            ).slice(-600),
          }
        }
      }
      // Fallback: copy-on-write clone local node_modules from main checkout (handles lockfile v3 vs older bun cleanly)
      const cloned = await this.cloneLocalNodeModules(worktreePath)
      if (cloned.ok) {
        return {
          ran: true,
          action: `cloned ${cloned.copied} local node_modules tree(s) into worktree`,
          ok: true,
          output: lockVersionSkew
            ? "Detected Bun lockfile version skew; cloned isolated node_modules from local checkout."
            : "Cloned isolated node_modules from local checkout.",
        }
      }
      return {
        ran: true,
        action: "bun install --frozen-lockfile",
        ok: false,
        output: redactSecrets(offlineErr.trim(), this.knownSecrets).slice(
          -1_000
        ),
      }
    }

    return { ran: false, action: "", ok: true, output: "" }
  }

  private async persistAttempts(
    jobId: string,
    attempts: readonly PrJobAttempt[]
  ): Promise<void> {
    await this.db.run(
      "UPDATE pr_worker_jobs SET attempts_json = ? WHERE id = ?",
      JSON.stringify(attempts),
      jobId
    )
  }

  private async executeJob(job: PrJobRecord): Promise<PrJobRecord> {
    await mkdir(this.worktreesDir, { recursive: true })
    const worktreePath = join(this.worktreesDir, job.id)
    const attempts: PrJobAttempt[] = []
    let worktreeCreated = false
    let hasCommittedChanges = false
    let depHealUsed = false

    try {
      const baseRef = await this.resolveBaseRef()
      const addRes = await runSubprocess(
        ["git", "worktree", "add", "-b", job.branchName, worktreePath, baseRef],
        { cwd: this.repoPath, timeoutMs: 30_000 }
      )
      if (addRes.exitCode !== 0) {
        throw new Error(
          `git worktree add failed: ${(addRes.stderr || addRes.stdout).trim().slice(0, 300)}`
        )
      }
      worktreeCreated = true

      // 1. Bootstrap worktree dependencies when configured or auto-detected (`bun.lock` + no `node_modules`)
      await this.onProgress?.(job, "Setting up isolated workspace…").catch(
        () => {}
      )
      const setup = await this.runDependencySetup(worktreePath, false)
      if (setup.ran) {
        attempts.push({
          attempt: 0,
          phase: "setup",
          ok: setup.ok,
          action: setup.action,
          outputTail: setup.output.slice(-300) || undefined,
          at: this.now(),
        })
        await this.persistAttempts(job.id, attempts)
        if (!setup.ok) {
          throw new Error(
            `Worktree setup '${setup.action}' failed: ${setup.output.slice(-400)}`
          )
        }
      }

      // 2. Optional initial coding agent pass inside the isolated worktree
      let agentSummary: string | null = null
      if (this.agentRunner) {
        const out = await this.agentRunner({ worktreePath, job })
        agentSummary = redactSecrets(out.summary, this.knownSecrets).slice(
          0,
          2_000
        )
        attempts.push({
          attempt: 0,
          phase: "agent",
          ok: true,
          action: agentSummary.slice(0, 240),
          at: this.now(),
        })
        await this.persistAttempts(job.id, attempts)
      }

      // 3. Verification + bounded self-healing loop
      let verificationPassed = true
      let verificationOutput: string | null = null
      if (this.verifyCommand.length > 0) {
        let fixAttempt = 0
        while (true) {
          await this.onProgress?.(
            job,
            fixAttempt === 0
              ? "Running checks…"
              : `Re-running checks after fix #${fixAttempt}…`
          ).catch(() => {})
          const verRes = await runSubprocess(this.verifyCommand, {
            cwd: worktreePath,
            timeoutMs: this.verifyTimeoutMs,
          })
          verificationPassed = verRes.exitCode === 0 && !verRes.timedOut
          verificationOutput = redactSecrets(
            `${verRes.stdout}\n${verRes.stderr}`.trim(),
            this.knownSecrets
          ).slice(-2_000)
          const category = verificationPassed
            ? undefined
            : classifyVerificationFailure(
                verRes.exitCode,
                verificationOutput,
                verRes.timedOut
              )

          attempts.push({
            attempt: fixAttempt,
            phase: "verify",
            ok: verificationPassed,
            diagnosis: category,
            action: this.verifyCommand.join(" "),
            outputTail: verificationOutput.slice(-350) || undefined,
            at: this.now(),
          })
          await this.persistAttempts(job.id, attempts)

          if (verificationPassed) break

          if (fixAttempt >= this.maxFixAttempts) {
            throw new Error(
              `Verification '${this.verifyCommand.join(" ")}' failed after ${fixAttempt} self-heal attempt(s) [${category}] (exit=${verRes.exitCode}): ${verificationOutput.slice(-400)}`
            )
          }

          fixAttempt += 1

          // Self-heal Case A: missing dependency / tool in worktree -> run dependency install once
          if (category === "missing_deps" && !depHealUsed) {
            depHealUsed = true
            const heal = await this.runDependencySetup(worktreePath, true)
            attempts.push({
              attempt: fixAttempt,
              phase: "self_heal",
              ok: heal.ran && heal.ok,
              diagnosis: "missing_deps",
              action: heal.ran
                ? `Re-ran setup: ${heal.action}`
                : "No setup command available to repair missing_deps",
              outputTail: heal.output.slice(-300) || undefined,
              at: this.now(),
            })
            await this.persistAttempts(job.id, attempts)
            if (heal.ran && heal.ok) continue
            throw new Error(
              `Verification failed [${category}] and dependency self-heal could not resolve it: ${heal.output.slice(-300) || verificationOutput.slice(-300)}`
            )
          }

          // Self-heal Case B: coding agent attached -> feed exact error & diff back for root-cause fix
          if (this.agentRunner) {
            const diffRes = await runSubprocess(["git", "diff"], {
              cwd: worktreePath,
            })
            const currentDiff = redactSecrets(
              diffRes.stdout,
              this.knownSecrets
            ).slice(0, 4_000)
            const healOut = await this.agentRunner({
              worktreePath,
              job,
              failureContext: {
                attempt: fixAttempt,
                category: category ?? "unknown",
                command: this.verifyCommand.join(" "),
                exitCode: verRes.exitCode,
                output: verificationOutput.slice(-1_800),
                currentDiff,
              },
            })
            const healSummary = redactSecrets(
              healOut.summary,
              this.knownSecrets
            ).slice(0, 2_000)
            agentSummary = agentSummary
              ? `${agentSummary}\n[Self-heal #${fixAttempt}] ${healSummary}`
              : healSummary
            attempts.push({
              attempt: fixAttempt,
              phase: "self_heal",
              ok: true,
              diagnosis: category,
              action: healSummary.slice(0, 300),
              at: this.now(),
            })
            await this.persistAttempts(job.id, attempts)
            continue
          }

          // No agent runner available to fix code/lint/test failures -> escalate cleanly with diagnosis
          throw new Error(
            `Verification '${this.verifyCommand.join(" ")}' failed [${category}] (exit=${verRes.exitCode}, no coding agent attached to auto-fix): ${verificationOutput.slice(-400)}`
          )
        }
      }

      // 4. Inspect git status / diff inside the worktree
      const statusRes = await runSubprocess(["git", "status", "--porcelain"], {
        cwd: worktreePath,
      })
      const hasChanges = statusRes.stdout.trim().length > 0
      let diffStat: string | null = null

      if (hasChanges) {
        await runSubprocess(["git", "add", "-A"], { cwd: worktreePath })
        const statRes = await runSubprocess(
          ["git", "diff", "--cached", "--stat"],
          { cwd: worktreePath }
        )
        diffStat = statRes.stdout.trim().slice(0, 1_500) || null
        const commitRes = await runSubprocess(
          ["git", "commit", "-m", `courage: ${job.title}`],
          {
            cwd: worktreePath,
            env: {
              ...buildSanitizedSubprocessEnv(),
              GIT_AUTHOR_NAME: "Courage Bot",
              GIT_AUTHOR_EMAIL: "courage-bot@users.noreply.github.com",
              GIT_COMMITTER_NAME: "Courage Bot",
              GIT_COMMITTER_EMAIL: "courage-bot@users.noreply.github.com",
            },
          }
        )
        if (commitRes.exitCode !== 0) {
          throw new Error(
            `git commit failed: ${(commitRes.stderr || commitRes.stdout).trim().slice(0, 300)}`
          )
        }
        hasCommittedChanges = true
      } else {
        // Also detect commits already made by the coding agent directly inside the worktree
        const aheadRes = await runSubprocess(
          ["git", "rev-list", "--count", `${baseRef}..HEAD`],
          { cwd: worktreePath }
        )
        const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0
        if (aheadCount > 0) {
          const statRes = await runSubprocess(
            ["git", "diff", "--stat", `${baseRef}..HEAD`],
            { cwd: worktreePath }
          )
          diffStat = statRes.stdout.trim().slice(0, 1_500) || null
          hasCommittedChanges = true
        }
      }

      // 5. Draft PR mode ONLY: push courage/* branch and open Draft PR targeting baseBranch (never main, never merge)
      let prUrl: string | null = null
      if (job.mode === "draft_pr") {
        if (!hasCommittedChanges) {
          throw new Error(
            "No file changes were produced; refusing to open an empty Draft PR."
          )
        }
        const ghEnv = buildSanitizedSubprocessEnv({ allowGitHubToken: true })
        const pushRes = await runSubprocess(
          ["git", "push", "-u", "origin", job.branchName],
          {
            cwd: worktreePath,
            timeoutMs: 60_000,
            env: ghEnv,
          }
        )
        if (pushRes.exitCode !== 0) {
          throw new Error(
            `git push failed: ${(pushRes.stderr || pushRes.stdout).trim().slice(0, 300)}`
          )
        }
        const prBody = [
          `Automated Draft PR created by Courage for request approved by ${job.requestedBy}.`,
          job.sourceUrl ? `Source: ${job.sourceUrl}` : "",
          diffStat ? `\`\`\`\n${diffStat}\n\`\`\`` : "",
        ]
          .filter(Boolean)
          .join("\n\n")
        const prRes = await runSubprocess(
          [
            "gh",
            "pr",
            "create",
            "--draft",
            "--base",
            job.baseBranch,
            "--head",
            job.branchName,
            "--title",
            job.title,
            "--body",
            prBody,
          ],
          { cwd: worktreePath, timeoutMs: 60_000, env: ghEnv }
        )
        if (prRes.exitCode !== 0) {
          throw new Error(
            `gh pr create failed: ${(prRes.stderr || prRes.stdout).trim().slice(0, 300)}`
          )
        }
        const urlMatch = /https:\/\/github\.com\/[^\s]+/.exec(prRes.stdout)
        prUrl = urlMatch ? urlMatch[0]! : prRes.stdout.trim()
      }

      await this.db.run(
        `UPDATE pr_worker_jobs
         SET status = 'completed', agent_summary = ?, diff_stat = ?, verification_passed = ?,
             verification_output = ?, pr_url = ?, attempts_json = ?, finished_at = ?
         WHERE id = ?`,
        agentSummary,
        diffStat,
        verificationPassed ? 1 : 0,
        verificationOutput,
        prUrl,
        JSON.stringify(attempts),
        this.now(),
        job.id
      )
    } catch (error) {
      const msg = redactSecrets(
        error instanceof Error ? error.message : String(error),
        this.knownSecrets
      ).slice(0, 1_500)
      await this.db.run(
        "UPDATE pr_worker_jobs SET status = 'failed', error = ?, attempts_json = ?, finished_at = ? WHERE id = ?",
        msg,
        JSON.stringify(attempts),
        this.now(),
        job.id
      )
    } finally {
      if (worktreeCreated) {
        await runSubprocess(
          ["git", "worktree", "remove", "--force", worktreePath],
          { cwd: this.repoPath }
        ).catch(() => {})
        await rm(worktreePath, { recursive: true, force: true }).catch(() => {})
        if (
          job.mode === "dry_run" &&
          !hasCommittedChanges &&
          !this.keepEmptyDryRunBranch
        ) {
          await runSubprocess(["git", "branch", "-D", job.branchName], {
            cwd: this.repoPath,
          }).catch(() => {})
        }
      }
    }

    return (await this.getById(job.id))!
  }
}
