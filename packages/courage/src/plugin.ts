import { createHmac, timingSafeEqual } from "node:crypto"
import { join } from "node:path"
import { PiAiModelRunner, type EnginePlugin } from "@agent-engine/core"
import {
  createCodexExecRunner,
  createPiDurableCodingRunner,
  WorktreePrWorker,
  type PrJobRecord,
  type PrWorkerMode,
} from "@agent-engine/pr-worker"
import { registerLessLonelyFeeds } from "./feeds.ts"
import {
  DEFAULT_FEATURE_REQUESTS_BOARD_ID,
  FeatureRequestsKanbanClient,
  KanbanDispatchPoller,
  type PinnedKanbanPropertyIds,
} from "./kanban.ts"
import { createIntake } from "./intake.ts"
import {
  LessLonelyNotionClient,
  type SubmissionDetails,
} from "./notion-client.ts"
import { LessLonelyPostgresClient } from "./postgres-client.ts"
import { createSignUpQueue } from "./sign-up-queue.ts"
import { createSubmissionDispatcher, isSandboxClient } from "./submissions.ts"
import {
  createLessLonelyToolPack,
  registerLessLonelyProposalHandlers,
  type KanbanWriteMode,
  type VibeCheckApprovalPayload,
  type VibeCheckWriteMode,
} from "./tools.ts"
import { VibeCheckDispatchPoller } from "./vibe-check-poller.ts"

function verifyTallySignature(
  body: Buffer,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader) return false
  const sig = Buffer.from(signatureHeader.trim())
  const expected = Buffer.from(
    createHmac("sha256", secret).update(body).digest("base64")
  )
  return sig.length === expected.length && timingSafeEqual(sig, expected)
}

type TallyField = {
  readonly key?: string
  readonly label?: unknown
  readonly type?: string
  readonly value?: unknown
  readonly options?: readonly { readonly id?: string; readonly text?: string }[]
}

function resolveTallyFieldValues(field: TallyField): string[] {
  const optMap = new Map<string, string>()
  for (const opt of field.options ?? []) {
    if (typeof opt?.id === "string" && typeof opt?.text === "string") {
      optMap.set(opt.id, opt.text.trim())
    }
  }
  const mapOne = (v: unknown): string => {
    if (typeof v === "string") {
      const trimmed = v.trim()
      return optMap.get(trimmed) ?? trimmed
    }
    if (typeof v === "number" || typeof v === "boolean") return String(v)
    return ""
  }
  if (Array.isArray(field.value)) {
    return field.value.map(mapOne).filter(Boolean)
  }
  const single = mapOne(field.value)
  return single ? [single] : []
}

function extractTallySubmission(parsed: {
  readonly eventType?: unknown
  readonly data?: {
    readonly submissionId?: unknown
    readonly responseId?: unknown
    readonly formId?: unknown
    readonly formName?: unknown
    readonly fields?: readonly TallyField[]
  }
}): {
  readonly ignored?: boolean
  readonly submissionId: string
  readonly formId: string
  readonly formName: string
  readonly respondentName: string
  readonly gatheringName: string
  readonly involvementTypes: string[]
  readonly url: string | null
  readonly email: string | null
  readonly phone: string | null
  readonly details: SubmissionDetails
} {
  if (
    typeof parsed.eventType === "string" &&
    parsed.eventType !== "FORM_RESPONSE"
  ) {
    return {
      ignored: true,
      submissionId: "",
      formId: "",
      formName: "",
      respondentName: "",
      gatheringName: "",
      involvementTypes: [],
      url: null,
      email: null,
      phone: null,
      details: {},
    }
  }
  const data = parsed.data ?? {}
  const submissionId =
    (typeof data.submissionId === "string" && data.submissionId.trim()) ||
    (typeof data.responseId === "string" && data.responseId.trim()) ||
    ""
  const formId = typeof data.formId === "string" ? data.formId.trim() : ""
  const formName = typeof data.formName === "string" ? data.formName.trim() : ""
  const fields = Array.isArray(data.fields) ? data.fields : []

  const labelOf = (f: TallyField) =>
    typeof f.label === "string" ? f.label.trim() : ""
  const findField = (re: RegExp) => fields.find((f) => re.test(labelOf(f)))

  const nameField =
    fields.find((f) => labelOf(f).toLowerCase() === "name") ??
    findField(/^(your |full )?name\b/i)
  const respondentName =
    (nameField ? resolveTallyFieldValues(nameField)[0] : "") ?? ""

  // Tally repeats a checkbox question as one true/false field per option, with the option
  // ("Become an organizer of a new gathering") in the label, so only short typed answers count here.
  const typedAnswers = fields.filter(
    (f) =>
      typeof f.value !== "boolean" && (f.type ?? "INPUT_TEXT") === "INPUT_TEXT"
  )
  const gatheringField =
    fields.find((f) =>
      /^name of (the |your )?(gathering|event)$/i.test(labelOf(f))
    ) ??
    typedAnswers.find(
      (f) =>
        f !== nameField &&
        /gathering|event name|what.*host|idea/i.test(labelOf(f))
    )
  const gatheringName =
    (gatheringField ? resolveTallyFieldValues(gatheringField)[0] : "") ?? ""

  const involvementField = findField(
    /involved|how.*(help|like)|looking to|role/i
  )
  const involvementTypes = involvementField
    ? resolveTallyFieldValues(involvementField)
    : []

  const urlField =
    fields.find((f) => f.type === "INPUT_LINK") ??
    findField(/\b(url|link|website|instagram|luma)\b/i)
  const rawUrl = (urlField ? resolveTallyFieldValues(urlField)[0] : "") ?? ""
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : null

  const emailField =
    fields.find((f) => f.type === "INPUT_EMAIL") ?? findField(/\bemail\b/i)
  const email =
    (emailField ? resolveTallyFieldValues(emailField)[0] : null) || null

  const phoneField =
    fields.find((f) => f.type === "INPUT_PHONE_NUMBER") ??
    findField(/\b(phone|whatsapp|mobile)\b/i)
  const phone =
    (phoneField ? resolveTallyFieldValues(phoneField)[0] : null) || null

  const answers = (re: RegExp) => {
    const field = fields.find(
      (f) => typeof f.value !== "boolean" && re.test(labelOf(f))
    )
    return field ? resolveTallyFieldValues(field) : []
  }
  const details: SubmissionDetails = {
    about: answers(/^tell us about your gathering/i)[0],
    days: answers(/^which days/i),
    timeOfDay: answers(/^what time of day/i),
    gatheringFrequency: answers(/^how often.*gathering run/i)[0],
    supportFrequency: answers(/^how often could you support/i)[0],
    anythingElse: answers(/^anything else/i)[0],
    source: "Form",
  }

  return {
    submissionId,
    formId,
    formName,
    respondentName,
    gatheringName,
    involvementTypes,
    url,
    email,
    phone,
    details,
  }
}

function readEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: unknown,
  fallbackKey: string
): string | undefined {
  const envName =
    typeof key === "string" && key.trim() ? key.trim() : fallbackKey
  const val = env[envName]?.trim()
  return val || undefined
}

/** Translates PR worker failure metadata into 1-2 plain English sentences for WhatsApp (zero shell dumps). */
export function summarizeJobFailure(job: PrJobRecord): string {
  const failedAttempt = [...job.attempts].reverse().find((a) => !a.ok)
  const heals = job.attempts.filter((a) => a.phase === "self_heal").length
  const err = (job.error ?? "").toLowerCase()

  let reason: string
  switch (failedAttempt?.diagnosis) {
    case "missing_deps":
      reason =
        "Dependencies couldn't be installed in the isolated workspace, so the build checks couldn't run."
      break
    case "formatting":
      reason = "The code formatter check caught a few style differences."
      break
    case "lint_or_typecheck":
      reason = "TypeScript or lint checks flagged an issue in the changes."
      break
    case "tests":
      reason = "One or more automated tests didn't pass during verification."
      break
    case "timeout":
      reason = "The verification check timed out before finishing."
      break
    default:
      if (err.includes("command not found")) {
        reason =
          "A required build tool wasn't available inside the isolated workspace."
      } else if (err.includes("unknownlockfileversion")) {
        reason =
          "The repo's lockfile version is newer than the local Bun install."
      } else if (err.includes("worktree") || err.includes("git ")) {
        reason = "Could not set up a clean local branch from the repo."
      } else {
        reason = "The build check hit an unexpected snag before finishing."
      }
      break
  }

  if (heals > 0) {
    const attemptWord =
      heals === 1 ? "an automatic fix" : `${heals} automatic fixes`
    return `${reason} I tried ${attemptWord}, and it still didn't pass.`
  }
  return reason
}

function summarizeDiffStat(diffStat: string | null): string {
  if (!diffStat?.trim()) return "No file changes needed."
  const lines = diffStat
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  return lines[lines.length - 1] ?? "Changes ready locally."
}

/**
 * Strictly capability-gated `@agent-engine/core` plugin for `lesslonely.to`.
 * Stage 1 defaults:
 * - Only `kanbanEnabled` is ON when `NOTION_API_KEY` (or `kanbanApiKeyEnv`) is present.
 * - `feedsEnabled`, `tallyEnabled`, `vibeCheckEnabled`, `publicEventsEnabled`, `schemaCheckEnabled`
 *   and `signUpQueueEnabled` all default to FALSE so unrelated routes/tools/feeds never activate unexpectedly.
 * - Requires explicit target channel IDs (`opsChannelId` / `kanbanChannelId`) instead of guessing.
 */
export const plugin: EnginePlugin = {
  name: "lesslonely",
  async setup(ctx) {
    const cfg = ctx.config
    const kanbanApiKey = readEnv(
      ctx.env,
      cfg.kanbanApiKeyEnv ?? cfg.notionApiKeyEnv,
      "NOTION_API_KEY"
    )
    const calendarNotionApiKey = readEnv(
      ctx.env,
      cfg.calendarNotionApiKeyEnv,
      "NOTION_CALENDAR_API_KEY"
    )
    const vibeCheckApiKey =
      readEnv(ctx.env, cfg.vibeCheckApiKeyEnv, "NOTION_VIBE_CHECK_API_KEY") ??
      calendarNotionApiKey
    const vibeCheckDataSourceId =
      typeof cfg.vibeCheckDataSourceId === "string" &&
      cfg.vibeCheckDataSourceId.trim()
        ? cfg.vibeCheckDataSourceId.trim()
        : undefined
    const databaseUrl = readEnv(ctx.env, cfg.databaseUrlEnv, "DATABASE_URL")
    const tallySecret = readEnv(
      ctx.env,
      cfg.tallySecretEnv,
      "TALLY_WEBHOOK_SECRET"
    )

    const kanbanEnabled = cfg.kanbanEnabled !== false && Boolean(kanbanApiKey)
    const publicEventsEnabled =
      cfg.publicEventsEnabled === true &&
      Boolean(databaseUrl || calendarNotionApiKey)
    const vibeCheckReadEnabled =
      cfg.vibeCheckReadEnabled === true && Boolean(vibeCheckApiKey)
    const feedsEnabled = cfg.feedsEnabled === true
    const tallyEnabled = cfg.tallyEnabled === true
    const vibeCheckEnabled = cfg.vibeCheckEnabled === true
    const vibeCheckPollerEnabled =
      cfg.vibeCheckPollerEnabled === true && Boolean(vibeCheckApiKey)
    const vibeCheckWriteMode: VibeCheckWriteMode =
      cfg.vibeCheckWriteMode === "full" ? "full" : "read_only"
    const intakeCfg = (
      typeof cfg.intake === "object" && cfg.intake !== null ? cfg.intake : {}
    ) as Record<string, unknown>
    const intakeChannelIds = Array.isArray(intakeCfg.channelIds)
      ? intakeCfg.channelIds.map(String)
      : []
    const intakeEnabled =
      intakeCfg.enabled === true && intakeChannelIds.length > 0
    const signUpQueueEnabled = cfg.signUpQueueEnabled === true
    const schemaCheckEnabled =
      cfg.schemaCheckEnabled === true && Boolean(calendarNotionApiKey)

    if (
      !kanbanEnabled &&
      !publicEventsEnabled &&
      !vibeCheckReadEnabled &&
      !tallyEnabled &&
      !vibeCheckEnabled &&
      !vibeCheckPollerEnabled &&
      !schemaCheckEnabled &&
      !intakeEnabled
    ) {
      return { active: false, reason: "no_lesslonely_capabilities_enabled" }
    }

    const kanbanChannelId =
      typeof cfg.kanbanChannelId === "string" && cfg.kanbanChannelId.trim()
        ? cfg.kanbanChannelId.trim()
        : typeof cfg.opsChannelId === "string" && cfg.opsChannelId.trim()
          ? cfg.opsChannelId.trim()
          : undefined

    if (kanbanEnabled && !kanbanChannelId) {
      throw new Error(
        "lesslonely plugin requires explicit config.kanbanChannelId (or config.opsChannelId) when kanbanEnabled is true."
      )
    }

    const postgres =
      publicEventsEnabled && databaseUrl
        ? new LessLonelyPostgresClient(databaseUrl)
        : undefined
    const notion =
      (publicEventsEnabled ||
        vibeCheckReadEnabled ||
        schemaCheckEnabled ||
        vibeCheckEnabled) &&
      calendarNotionApiKey
        ? new LessLonelyNotionClient({ apiKey: calendarNotionApiKey })
        : undefined

    const vibeCheckNotion =
      (vibeCheckReadEnabled ||
        vibeCheckEnabled ||
        vibeCheckPollerEnabled ||
        tallyEnabled ||
        intakeEnabled) &&
      vibeCheckApiKey
        ? vibeCheckApiKey === calendarNotionApiKey &&
          !vibeCheckDataSourceId &&
          notion
          ? notion
          : new LessLonelyNotionClient({
              apiKey: vibeCheckApiKey,
              getInvolvedDataSourceId: vibeCheckDataSourceId,
            })
        : undefined

    const kanban = kanbanEnabled
      ? new FeatureRequestsKanbanClient({
          apiKey: kanbanApiKey!,
          boardId:
            (typeof cfg.kanbanBoardId === "string" && cfg.kanbanBoardId) ||
            ctx.env.FEATURE_REQUESTS_BOARD_ID ||
            DEFAULT_FEATURE_REQUESTS_BOARD_ID,
          dataSourceId:
            (typeof cfg.kanbanDataSourceId === "string" &&
              cfg.kanbanDataSourceId) ||
            ctx.env.FEATURE_REQUESTS_DATA_SOURCE_ID,
          propertyIds:
            (cfg.kanbanPropertyIds as PinnedKanbanPropertyIds | undefined) ??
            undefined,
        })
      : undefined

    const kanbanWriteMode: KanbanWriteMode =
      cfg.kanbanWriteMode === "create_only" || cfg.kanbanWriteMode === "full"
        ? cfg.kanbanWriteMode
        : "read_only"

    // Optional Stage 2 sandboxed worktree PR worker (defaults strictly to dry_run — never pushes to git!)
    const prCfg =
      typeof cfg.prWorker === "object" &&
      cfg.prWorker !== null &&
      !Array.isArray(cfg.prWorker)
        ? (cfg.prWorker as Record<string, unknown>)
        : undefined
    let prWorker: WorktreePrWorker | undefined
    const jobStatusMessages = new Map<string, string>()

    const openJobStatusBubble = async (
      job: PrJobRecord,
      actionLabel: string
    ): Promise<void> => {
      if (!kanbanChannelId) return
      const sent = await ctx.surface.sendMessage({
        channelId: kanbanChannelId,
        text: `🛠️ On it. Starting ${actionLabel} for *${job.title}*…`,
      })
      jobStatusMessages.set(job.id, sent.messageId)
      await ctx.engine.interactive.bindMessageContext({
        channelId: kanbanChannelId,
        messageId: sent.messageId,
        kind: "pr_job",
        entityId: job.id,
        label: job.title,
        metadata: {
          mode: job.mode,
          branchName: job.branchName,
          sourceId: job.sourceId,
          sourceUrl: job.sourceUrl,
        },
      })
    }

    if (prCfg && prCfg.enabled === true && kanbanChannelId) {
      const repoPath =
        typeof prCfg.repoPath === "string" ? prCfg.repoPath.trim() : ""
      const worktreesDir =
        typeof prCfg.worktreesDir === "string" ? prCfg.worktreesDir.trim() : ""
      if (!repoPath || !worktreesDir) {
        throw new Error(
          "lesslonely plugin config.prWorker requires non-empty 'repoPath' and 'worktreesDir' when enabled."
        )
      }
      const mode: PrWorkerMode =
        prCfg.mode === "draft_pr" ? "draft_pr" : "dry_run"
      const setupCommand = Array.isArray(prCfg.setupCommand)
        ? prCfg.setupCommand.map(String)
        : undefined
      const verifyCommand = Array.isArray(prCfg.verifyCommand)
        ? prCfg.verifyCommand.map(String)
        : undefined
      const maxFixAttempts =
        typeof prCfg.maxFixAttempts === "number" ? prCfg.maxFixAttempts : 2
      const prKnownSecrets = [
        kanbanApiKey,
        calendarNotionApiKey,
        vibeCheckApiKey,
        databaseUrl,
        tallySecret,
        ctx.env.WAHA_API_KEY,
        ctx.env.WAHA_WEBHOOK_HMAC_KEY,
        ctx.env.OPENAI_API_KEY,
        ctx.env.ANTHROPIC_API_KEY,
        ctx.env.GEMINI_API_KEY,
        ctx.env.GH_TOKEN,
        ctx.env.GITHUB_TOKEN,
      ].filter((v): v is string => Boolean(v && v.trim()))

      const useNativePiAgent =
        prCfg.useNativePiAgent === true || prCfg.codingAgent === "pi"
      let agentRunner
      if (useNativePiAgent) {
        if (!(ctx.engine.modelRunner instanceof PiAiModelRunner)) {
          throw new Error(
            "lesslonely plugin prWorker.useNativePiAgent requires PiAiModelRunner on AgentEngine."
          )
        }
        const deepRoute = ctx.engine.modelRunner.getRoute("deep")
        agentRunner = createPiDurableCodingRunner({
          models: ctx.engine.modelRunner.getModels(),
          provider:
            typeof prCfg.provider === "string"
              ? prCfg.provider
              : deepRoute.provider,
          modelId:
            typeof prCfg.modelId === "string"
              ? prCfg.modelId
              : deepRoute.modelId,
          reasoning: deepRoute.reasoning,
          transcriptsDir: join(worktreesDir, ".pi-runs"),
          maxTurns: typeof prCfg.maxTurns === "number" ? prCfg.maxTurns : 25,
          knownSecrets: prKnownSecrets,
        })
      } else if (prCfg.useCodexExec === true) {
        agentRunner = createCodexExecRunner({
          model:
            typeof prCfg.codexModel === "string" ? prCfg.codexModel : undefined,
        })
      }
      prWorker = await WorktreePrWorker.open({
        db: ctx.engine.database,
        repoPath,
        worktreesDir,
        baseBranch:
          typeof prCfg.baseBranch === "string" ? prCfg.baseBranch : "staging",
        mode,
        setupCommand,
        verifyCommand,
        maxFixAttempts,
        knownSecrets: prKnownSecrets,
        agentRunner,
        onProgress: async (job, message) => {
          const messageId = jobStatusMessages.get(job.id)
          if (!messageId || !ctx.surface.editMessage) return
          await ctx.surface
            .editMessage({
              channelId: kanbanChannelId,
              messageId,
              text: `🛠️ *${job.title}*\n${message}`,
            })
            .catch(() => {})
        },
        onJobFinished: async (job) => {
          const runLabel = job.mode === "draft_pr" ? "Draft PR" : "Dry run"
          const heals = job.attempts.filter(
            (a) => a.phase === "self_heal"
          ).length
          const finalText =
            job.status === "completed"
              ? [
                  `✅ *${runLabel} passed*\n*${job.title}*`,
                  `All checks are green${heals > 0 ? ` (self-healed ${heals}x along the way)` : ""}. ${summarizeDiffStat(job.diffStat)}`,
                  job.prUrl ?? null,
                ]
                  .filter(Boolean)
                  .join("\n\n")
              : [
                  `⚠️ *${runLabel} didn't pass*\n*${job.title}*`,
                  summarizeJobFailure(job),
                  ctx.surface.sendPoll
                    ? "Tap an option below, or swipe-reply here with any guidance."
                    : "Swipe-reply to this message to retry or ask for the full error log.",
                ].join("\n\n")

          const existingMsgId = jobStatusMessages.get(job.id)
          jobStatusMessages.delete(job.id)

          let finalMessageId = existingMsgId
          if (existingMsgId && ctx.surface.editMessage) {
            try {
              const edited = await ctx.surface.editMessage({
                channelId: kanbanChannelId,
                messageId: existingMsgId,
                text: finalText,
              })
              finalMessageId = edited.messageId
            } catch {
              const sent = await ctx.surface
                .sendMessage({ channelId: kanbanChannelId, text: finalText })
                .catch(() => null)
              finalMessageId = sent?.messageId
            }
          } else {
            const sent = await ctx.surface
              .sendMessage({ channelId: kanbanChannelId, text: finalText })
              .catch(() => null)
            finalMessageId = sent?.messageId
          }

          if (finalMessageId) {
            await ctx.engine.interactive
              .bindMessageContext({
                channelId: kanbanChannelId,
                messageId: finalMessageId,
                kind: "pr_job",
                entityId: job.id,
                label: job.title,
                metadata: {
                  mode: job.mode,
                  status: job.status,
                  branchName: job.branchName,
                  sourceId: job.sourceId,
                },
              })
              .catch(() => {})
          }

          if (job.status === "failed" && ctx.surface.sendPoll) {
            await ctx.engine.interactive
              .postActionPoll(ctx.surface, {
                channelId: kanbanChannelId,
                kind: "lesslonely:pr_job_failed",
                question: `${job.title.slice(0, 58)} · next step? (30s undo)`,
                options: [
                  { label: "Retry build now", action: "retry" },
                  {
                    label: "Show full error log",
                    action: "show_logs",
                    instant: true,
                  },
                  { label: "Leave it for now", action: "leave" },
                ],
                payload: { jobId: job.id, title: job.title },
                requiredRoles: ["admin", "organizer"],
                singleUse: true,
                policy: {
                  mode: "grace_timer",
                  graceSeconds: 30,
                  quorum: 1,
                  vetoAction: "leave",
                },
              })
              .catch(() => {})
          }

          if (
            kanban &&
            kanbanWriteMode === "full" &&
            job.sourceId &&
            job.status === "completed"
          ) {
            const noteText = [
              `Job ${job.id} (${job.mode}) completed on ${job.branchName}.`,
              summarizeDiffStat(job.diffStat),
            ].join(" ")
            await kanban
              .updateCard({
                pageId: job.sourceId,
                ...(job.prUrl ? { prUrl: job.prUrl } : {}),
                notes: noteText,
              })
              .catch(() => {})
          }
        },
      })
      await prWorker.recoverInterrupted()

      ctx.engine.interactive.registerPollHandler<{
        jobId: string
        title: string
      }>(
        "lesslonely:pr_job_failed",
        async ({ poll, action, voter, channel }) => {
          const { jobId, title } = poll.payload
          if (action === "retry") {
            // Active-job guard: prevent duplicate concurrent retries for the same card/title
            const recent = await prWorker!.listRecent(10)
            const active = recent.find(
              (j) =>
                (j.status === "queued" || j.status === "running") &&
                j.title === title
            )
            if (active) {
              await ctx.surface.sendMessage({
                channelId: channel.channelId,
                text: `Already running a build for *${title}* — I'll update that status bubble when it finishes.`,
              })
              return
            }
            try {
              const retried = await prWorker!.retry(jobId, {
                requestedBy: voter.displayName,
              })
              await openJobStatusBubble(
                retried,
                retried.mode === "draft_pr"
                  ? "a draft PR retry"
                  : "a fresh local dry run"
              )
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              await ctx.surface.sendMessage({
                channelId: channel.channelId,
                text: `Couldn't restart *${title}*: ${msg.slice(0, 180)}`,
              })
            }
            return
          }
          if (action === "show_logs") {
            const job = await prWorker!.getById(jobId)
            if (!job) {
              await ctx.surface.sendMessage({
                channelId: channel.channelId,
                text: `Couldn't find the build log for *${title}* anymore.`,
              })
              return
            }
            const rawLog = (
              job.verificationOutput ||
              job.error ||
              "No verification output recorded."
            ).trim()
            const snippet =
              rawLog.length > 1100 ? `…\n${rawLog.slice(-1100)}` : rawLog
            await ctx.surface.sendMessage({
              channelId: channel.channelId,
              text: `*Error log for ${job.title}*\n\n\`\`\`\n${snippet}\n\`\`\``,
            })
            return
          }
          await ctx.surface.sendMessage({
            channelId: channel.channelId,
            text: `Got it, leaving *${title}* alone for now.`,
          })
        }
      )
    }

    const submissionsChannelId =
      typeof cfg.tallyChannelId === "string" && cfg.tallyChannelId.trim()
        ? cfg.tallyChannelId.trim()
        : kanbanChannelId
    if (
      signUpQueueEnabled &&
      (vibeCheckWriteMode !== "full" ||
        !isSandboxClient(vibeCheckNotion) ||
        !submissionsChannelId)
    ) {
      throw new Error(
        "lesslonely signUpQueueEnabled needs vibeCheckWriteMode 'full', a sandbox vibeCheckDataSourceId and tallyChannelId (or opsChannelId)."
      )
    }
    const signUpQueue = signUpQueueEnabled
      ? await createSignUpQueue({
          engine: ctx.engine,
          surface: ctx.surface,
          channelId: submissionsChannelId!,
          signUps: vibeCheckNotion!,
          calendar: notion,
        })
      : undefined
    if (signUpQueue) {
      // Registered before the sign-up chat, so an organizer's "next" is never taken as an answer.
      ctx.engine.registerMessageInterceptor(signUpQueue.handle)
      ctx.registerPoller("lesslonely:sign-up-queue", signUpQueue.prepare)
    }

    const toolDeps = {
      engine: ctx.engine,
      signUpsSection: signUpQueue?.briefSection,
      signUpDone: signUpQueue?.alreadyDone,
      signUpRelease: signUpQueue?.release,
      postgres,
      notion,
      vibeCheckNotion,
      kanban,
      kanbanWriteMode,
      vibeCheckWriteMode,
      enablePublicEventTools: publicEventsEnabled,
      enableVibeCheckReadTools: vibeCheckReadEnabled,
      enableVibeCheckTools:
        vibeCheckEnabled || vibeCheckPollerEnabled || tallyEnabled,
      enableSchemaCheckTool: schemaCheckEnabled,
      kanbanInProgressStatus:
        (typeof cfg.kanbanInProgressStatus === "string" &&
          cfg.kanbanInProgressStatus) ||
        ctx.env.KANBAN_IN_PROGRESS_STATUS ||
        "In progress",
      approvalStatusProperty: ctx.env.NOTION_APPROVAL_STATUS_PROP ?? "Status",
      approvalStatusType:
        cfg.approvalStatusType === "select"
          ? ("select" as const)
          : ("status" as const),
      approvalStatusValue:
        ctx.env.NOTION_APPROVAL_STATUS_VALUE ?? "Vibe Passed",
      approvalNotesProperty: ctx.env.NOTION_APPROVAL_NOTES_PROP,
      ...(prWorker
        ? {
            onFeatureBuildApproved: async (
              payload: {
                pageId: string
                title: string
                notionUrl: string
                notes?: string
              },
              approverName: string
            ) => {
              const job = await prWorker!.enqueue({
                title: payload.title,
                instructions:
                  payload.notes ??
                  `Implement feature request: ${payload.title}`,
                requestedBy: approverName,
                sourceId: payload.pageId,
                sourceUrl: payload.notionUrl,
              })
              await openJobStatusBubble(
                job,
                prWorker!.mode === "draft_pr"
                  ? "a draft PR build"
                  : "a local dry run"
              )
              return {
                summary:
                  prWorker!.mode === "draft_pr"
                    ? `Started draft PR build for ${job.title} (${job.id}).`
                    : `Started local dry run for ${job.title} (${job.id}).`,
                silent: true,
              }
            },
            listPrJobs: async () =>
              (await prWorker!.listRecent(10)).map((j) => ({
                id: j.id,
                title: j.title,
                mode: j.mode,
                status: j.status,
                branchName: j.branchName,
                verificationPassed: j.verificationPassed,
                selfHealCount: j.attempts.filter((a) => a.phase === "self_heal")
                  .length,
                prUrl: j.prUrl,
                error: j.error,
              })),
            inspectPrJob: async (jobId: string) => {
              const j = await prWorker!.getById(jobId)
              if (!j) return null
              return {
                id: j.id,
                title: j.title,
                mode: j.mode,
                status: j.status,
                branchName: j.branchName,
                baseBranch: j.baseBranch,
                verificationPassed: j.verificationPassed,
                diffStat: j.diffStat,
                prUrl: j.prUrl,
                error: j.error,
                attempts: j.attempts,
              }
            },
            retryPrJob: async (
              jobId: string,
              requestedBy: string,
              guidance?: string
            ) => {
              const retried = await prWorker!.retry(jobId, {
                requestedBy,
                guidance,
              })
              await openJobStatusBubble(
                retried,
                retried.mode === "draft_pr"
                  ? "a draft PR retry"
                  : "a fresh local dry run"
              )
              return {
                queued: true,
                newJobId: retried.id,
                retriedFrom: jobId,
                branchName: retried.branchName,
                mode: retried.mode,
              }
            },
          }
        : {}),
    }

    registerLessLonelyProposalHandlers(toolDeps)
    ctx.engine.registerToolPack(createLessLonelyToolPack(toolDeps))

    if (
      vibeCheckEnabled ||
      vibeCheckPollerEnabled ||
      tallyEnabled ||
      intakeEnabled
    ) {
      const vcClient = vibeCheckNotion ?? notion
      ctx.engine.interactive.registerPollHandler<{
        pageId?: string
        applicantName: string
        gatheringName?: string
        proposalId?: string
      }>(
        "lesslonely:vibe_check_menu",
        async ({ poll, action, voter, channel }) => {
          const { pageId, applicantName, gatheringName, proposalId } =
            poll.payload

          if (
            action !== "vibe_passed" &&
            action !== "vibe_failed" &&
            action !== "dismiss"
          ) {
            // Polls posted before contact details moved out of chat can still offer "Show email / phone".
            await ctx.surface.sendMessage({
              channelId: channel.channelId,
              text: `Contact details for *${applicantName}* are in their Notion entry${pageId ? `:\nhttps://www.notion.so/${pageId.replace(/-/g, "")}` : "."}`,
            })
            return
          }

          const done = pageId && (await signUpQueue?.alreadyDone(pageId))
          if (done) {
            await ctx.surface.sendMessage({
              channelId: channel.channelId,
              text: done,
            })
            return
          }

          if (action === "dismiss") {
            if (pageId) await signUpQueue?.skipped(pageId)
            if (proposalId) {
              await ctx.engine.proposals
                .cancel(proposalId, voter, {
                  expectedChannelId: channel.channelId,
                  note: "Dismissed via poll",
                })
                .catch(() => {})
            }
            await ctx.surface.sendMessage({
              channelId: channel.channelId,
              text: signUpQueue
                ? `Skipping *${applicantName}* for now. They're still on the list.`
                : `Dismissed *${applicantName}*.`,
            })
            return
          }

          const targetStatus =
            action === "vibe_failed" ? "Vibe Failed" : "Vibe Passed"
          if (vibeCheckWriteMode === "full" && vcClient && pageId) {
            await vcClient.updatePageApproval({
              pageId,
              statusPropertyName: toolDeps.approvalStatusProperty,
              statusPropertyType: toolDeps.approvalStatusType,
              statusValue: targetStatus,
              notesPropertyName: toolDeps.approvalNotesProperty,
              notes: [
                `${targetStatus} by ${voter.displayName} via #ops poll`,
                gatheringName ? `Gathering: ${gatheringName}` : "",
              ]
                .filter(Boolean)
                .join(" | "),
              expectedDataSourceId: vibeCheckNotion
                ? vcClient.getInvolvedDataSourceId
                : undefined,
            })
            if (proposalId) {
              await ctx.engine.proposals
                .cancel(proposalId, voter, {
                  expectedChannelId: channel.channelId,
                  note: `Resolved via poll (${targetStatus})`,
                })
                .catch(() => {})
            }
            // The tick on their message and the poll's own confirmation say it all.
            const ticked = await signUpQueue?.markDecided(
              pageId,
              targetStatus,
              voter.displayName
            )
            if (ticked) return
            await ctx.surface.sendMessage({
              channelId: channel.channelId,
              text:
                targetStatus === "Vibe Passed"
                  ? `✅ Marked *${applicantName}* as *Vibe Passed* in Notion (by ${voter.displayName}).`
                  : `Noted. Marked *${applicantName}* as *Vibe Failed* in Notion (by ${voter.displayName}).`,
            })
            return
          }

          if (proposalId) {
            await ctx.engine.proposals
              .cancel(proposalId, voter, {
                expectedChannelId: channel.channelId,
                note: `Dry-run via poll (${targetStatus})`,
              })
              .catch(() => {})
          }
          await ctx.surface.sendMessage({
            channelId: channel.channelId,
            text: `Recorded *${applicantName}* as *${targetStatus}* (read-only mode, Notion unchanged).`,
          })
        }
      )
    }

    if (feedsEnabled && kanbanChannelId) {
      const eventsChannelId =
        typeof cfg.eventsChannelId === "string"
          ? cfg.eventsChannelId.trim()
          : undefined
      registerLessLonelyFeeds({
        engine: ctx.engine,
        surface: ctx.surface,
        opsChannelId: kanbanChannelId,
        eventsChannelId,
        postgres,
        notion,
        vibeCheckNotion,
        signUpsSection: signUpQueue?.briefSection,
      })
    }

    if (kanban && kanbanChannelId && cfg.kanbanPollerEnabled !== false) {
      const triggerStatuses = Array.isArray(cfg.kanbanTriggerStatuses)
        ? cfg.kanbanTriggerStatuses.map(String)
        : ctx.env.KANBAN_TRIGGER_STATUSES
          ? ctx.env.KANBAN_TRIGGER_STATUSES.split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined

      const approvalQuorum =
        typeof prCfg?.approvalQuorum === "number"
          ? prCfg.approvalQuorum
          : prWorker?.mode === "draft_pr"
            ? 2
            : 1

      const poller = await KanbanDispatchPoller.open({
        engine: ctx.engine,
        surface: ctx.surface,
        kanban,
        opsChannelId: kanbanChannelId,
        triggerStatuses,
        hasPrWorker: Boolean(prWorker),
        prWorkerMode: prWorker?.mode ?? "dry_run",
        approvalQuorum,
        maxDispatchesPerPoll:
          typeof cfg.maxDispatchesPerPoll === "number"
            ? cfg.maxDispatchesPerPoll
            : 3,
      })

      if (prWorker && approvalQuorum >= 2) {
        ctx.engine.interactive.registerPollHandler<{
          pageId: string
          title: string
          notionUrl: string
          notes?: string
          proposalId?: string
        }>(
          "lesslonely:kanban_build_vote",
          async ({ poll, action, voter, channel }) => {
            const { pageId, title, notionUrl, notes, proposalId } = poll.payload
            if (action !== "approve_build") {
              if (proposalId) {
                await ctx.engine.proposals
                  .cancel(proposalId, voter, {
                    expectedChannelId: channel.channelId,
                    note: "Skipped via vote",
                  })
                  .catch(() => {})
              }
              return
            }
            if (proposalId) {
              await ctx.engine.proposals
                .cancel(proposalId, voter, {
                  expectedChannelId: channel.channelId,
                  note: "Approved via quorum vote",
                })
                .catch(() => {})
            }
            if (kanbanWriteMode === "full") {
              await kanban
                .updateCard({ pageId, status: toolDeps.kanbanInProgressStatus })
                .catch(() => {})
            }
            const job = await prWorker!.enqueue({
              title,
              instructions: notes ?? `Implement feature request: ${title}`,
              requestedBy: voter.displayName,
              sourceId: pageId,
              sourceUrl: notionUrl,
            })
            await openJobStatusBubble(
              job,
              prWorker!.mode === "draft_pr"
                ? "a draft PR build"
                : "a local dry run"
            )
          }
        )
      }

      ctx.registerPoller("lesslonely:kanban", async () => {
        await poller.pollOnce()
      })
    }

    // The queue replaces one card per sign-up.
    if (
      vibeCheckPollerEnabled &&
      vibeCheckNotion &&
      kanbanChannelId &&
      !signUpQueue
    ) {
      const vcPoller = await VibeCheckDispatchPoller.open({
        engine: ctx.engine,
        surface: ctx.surface,
        notion: vibeCheckNotion,
        opsChannelId: kanbanChannelId,
        writesEnabled: vibeCheckWriteMode === "full",
        maxDispatchesPerPoll:
          typeof cfg.maxVibeDispatchesPerPoll === "number"
            ? cfg.maxVibeDispatchesPerPoll
            : 3,
      })
      ctx.registerPoller("lesslonely:vibechecks", async () => {
        await vcPoller.pollOnce()
      })
    }

    if ((tallyEnabled || intakeEnabled) && !submissionsChannelId) {
      throw new Error(
        "lesslonely plugin requires config.tallyChannelId (or opsChannelId) when tallyEnabled or intake is on."
      )
    }
    const submissions =
      tallyEnabled || intakeEnabled
        ? await createSubmissionDispatcher({
            engine: ctx.engine,
            surface: ctx.surface,
            channelId: submissionsChannelId!,
            notion: vibeCheckWriteMode === "full" ? vibeCheckNotion : undefined,
            onQueued: signUpQueue
              ? () =>
                  void signUpQueue
                    .prepare()
                    .catch((err) =>
                      console.error(
                        "[sign-ups] could not post a new sign-up:",
                        err instanceof Error ? err.message : String(err)
                      )
                    )
              : undefined,
          })
        : undefined

    if (intakeEnabled) {
      if (vibeCheckWriteMode !== "full" || !isSandboxClient(vibeCheckNotion)) {
        throw new Error(
          "lesslonely intake needs vibeCheckWriteMode 'full' and a sandbox vibeCheckDataSourceId."
        )
      }
      const intake = await createIntake({
        engine: ctx.engine,
        surface: ctx.surface,
        channelIds: intakeChannelIds,
        submit: (input, beforeCard) =>
          submissions!.submit(input, { requireNotion: true, beforeCard }),
      })
      ctx.engine.registerMessageInterceptor(intake.handle)
      ctx.registerPoller("lesslonely:intake-cleanup", intake.cleanUp)
    }

    if (tallyEnabled) {
      ctx.registerWebhook("/webhooks/tally", async (req) => {
        if (req.method !== "POST")
          return new Response("Method Not Allowed", { status: 405 })
        // Fail closed when secret is missing (matches lesslonely.to's webhook)
        if (!tallySecret) {
          return Response.json(
            { error: "Tally webhook secret is not configured" },
            { status: 503 }
          )
        }
        const raw = Buffer.from(await req.arrayBuffer())
        if (raw.byteLength > 64 * 1024) {
          return Response.json({ error: "Payload too large" }, { status: 413 })
        }
        if (
          !verifyTallySignature(
            raw,
            req.headers.get("Tally-Signature"),
            tallySecret
          )
        ) {
          return Response.json(
            { error: "Invalid Tally signature" },
            { status: 401 }
          )
        }
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 })
        }
        const extracted = extractTallySubmission(parsed)
        if (extracted.ignored) {
          return Response.json({ ignored: true }, { status: 200 })
        }
        const { submissionId, respondentName: name } = extracted
        if (!submissionId) {
          return Response.json(
            { error: "Missing submissionId" },
            { status: 400 }
          )
        }
        if (!name) {
          return Response.json({ error: "Missing Name field" }, { status: 422 })
        }

        const result = await submissions!.submit({
          submissionId,
          name,
          gatheringName: extracted.gatheringName,
          involvementTypes: extracted.involvementTypes,
          url: extracted.url,
          email: extracted.email,
          phone: extracted.phone,
          formName: extracted.formName,
          details: extracted.details,
        })
        if (result.duplicate) {
          return Response.json(
            { duplicate: true, proposalId: result.proposalId },
            { status: 200 }
          )
        }
        return Response.json(
          {
            accepted: true,
            proposalId: result.proposalId,
            ...(result.notionPageId
              ? { notionPageId: result.notionPageId }
              : {}),
          },
          { status: 202 }
        )
      })
    }

    return {
      active: true,
      stop: async () => {
        await postgres?.close()
      },
    }
  },
}

export default plugin
