import type { AgentEngine, SurfaceAdapter } from "@agent-engine/core"
import { LESSLONELY_GET_INVOLVED_SOURCE } from "./contract.ts"
import type {
  LessLonelyNotionClient,
  SubmissionDetails,
} from "./notion-client.ts"
import type { VibeCheckApprovalPayload } from "./tools.ts"

/** One "Get involved" sign-up, whether it came from the form or a WhatsApp chat. */
export type InvolvementSubmission = {
  readonly submissionId: string
  readonly name: string
  readonly gatheringName?: string
  readonly involvementTypes: readonly string[]
  readonly url?: string | null
  readonly email?: string | null
  readonly phone?: string | null
  readonly formName?: string
  readonly details?: SubmissionDetails
}

export type SubmitResult = {
  readonly duplicate: boolean
  readonly proposalId: string
  readonly notionPageId?: string
}

export type SubmitOptions = {
  /** Fail instead of continuing without a saved row. */
  readonly requireNotion?: boolean
  /** Runs after the row is saved and before the card goes out, e.g. to thank the person first. */
  readonly beforeCard?: () => Promise<void>
}

/** The vibe-check poll only asks for a decision. Contact details stay in Notion, linked from the card. */
export const VIBE_CHECK_POLL_OPTIONS = [
  { label: "Mark Vibe Passed", action: "vibe_passed" },
  { label: "Mark Vibe Failed", action: "vibe_failed" },
  { label: "Dismiss", action: "dismiss" },
] as const

const normId = (id: string) => id.replace(/-/g, "").toLowerCase()

/** True only for a configured copy of the sign-ups database, never the live one. */
export function isSandboxClient(
  notion: LessLonelyNotionClient | undefined
): notion is LessLonelyNotionClient {
  return (
    Boolean(notion) &&
    normId(notion!.getInvolvedDataSourceId) !==
      normId(LESSLONELY_GET_INVOLVED_SOURCE.sourceId)
  )
}

/** Keeps applicant text on one line and stops it from adding its own WhatsApp formatting to the card. */
export const plain = (text: string, max: number) => {
  const flat = text
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/** People sometimes type their number or email into a description. Those stay in Notion. */
export const hideContacts = (text: string) =>
  text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")

export function buildSubmissionCard(
  input: InvolvementSubmission,
  notionUrl?: string,
  footer?: string
): string {
  const d = input.details ?? {}
  const isHost =
    input.involvementTypes.length === 0 ||
    input.involvementTypes.some((t) => !/\bsupporter\b/i.test(t))
  const when = [
    d.days?.join(", "),
    d.timeOfDay?.join(", "),
    d.gatheringFrequency,
  ]
    .filter(Boolean)
    .join(" · ")
  const lines = [
    input.gatheringName
      ? `Gathering: *${plain(hideContacts(input.gatheringName), 120)}*`
      : null,
    d.about ? `About: ${plain(hideContacts(d.about), 200)}` : null,
    when ? `When: ${when}` : null,
    input.involvementTypes.length > 0
      ? `Looking to: ${input.involvementTypes.join(", ")}`
      : null,
    d.supportFrequency ? `Can support: ${d.supportFrequency}` : null,
  ].filter(Boolean)
  return [
    `👋 *${isHost ? "New host wants to join" : "New supporter wants to join"}:* ${plain(input.name, 80)}`,
    lines.join("\n"),
    input.url,
    notionUrl ? `Contact details are in Notion:\n${notionUrl}` : null,
    footer,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/**
 * Saves a sign-up to the sandbox Notion copy, then posts its card and vibe-check poll.
 * Reusing a `submissionId` never creates a second row or card.
 */
export async function createSubmissionDispatcher(deps: {
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  readonly channelId: string
  /** Set only when writing rows is allowed. The live database is refused here and in the client. */
  readonly notion?: LessLonelyNotionClient
  /** Leaves posting to the sign-up queue, and tells it when someone new was saved. */
  readonly onQueued?: () => void
}): Promise<{
  find(submissionId: string): Promise<string | undefined>
  submit(
    input: InvolvementSubmission,
    options?: SubmitOptions
  ): Promise<SubmitResult>
}> {
  const db = deps.engine.database
  await db.exec(`
    CREATE TABLE IF NOT EXISTS lesslonely_tally_submissions (
      submission_id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      received_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS lesslonely_vibecheck_dispatched (
      page_id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      dispatched_at INTEGER NOT NULL
    ) STRICT;
  `)

  const find = async (submissionId: string) =>
    (
      await db.get<{ proposal_id: string }>(
        "SELECT proposal_id FROM lesslonely_tally_submissions WHERE submission_id = ?",
        submissionId
      )
    )?.proposal_id

  const postCard = async (
    input: InvolvementSubmission,
    proposalId: string,
    notionPageId?: string,
    notionUrl?: string
  ) => {
    const hasPoll = Boolean(deps.surface.sendPoll)
    const sent = await deps.surface.sendMessage({
      channelId: deps.channelId,
      text: buildSubmissionCard(
        input,
        notionUrl,
        hasPoll
          ? undefined
          : "Tap 👍 to mark them *Vibe Passed* (or 👎 to pass)."
      ),
    })
    await deps.engine.interactive.bindMessageContext({
      channelId: deps.channelId,
      messageId: sent.messageId,
      kind: "vibe_check",
      entityId: notionPageId ?? input.submissionId,
      label: input.name,
      metadata: {
        submissionId: input.submissionId,
        gatheringName: input.gatheringName || undefined,
        notionUrl,
        proposalId,
      },
    })
    const poll = hasPoll
      ? await deps.engine.interactive
          .postActionPoll(deps.surface, {
            channelId: deps.channelId,
            kind: "lesslonely:vibe_check_menu",
            question: `${plain(input.name, 80)} · vibe check (60s undo)`,
            options: [...VIBE_CHECK_POLL_OPTIONS],
            payload: {
              pageId: notionPageId ?? "",
              applicantName: input.name,
              gatheringName: input.gatheringName || undefined,
              proposalId,
            },
            requiredRoles: ["admin", "organizer", "vibe_checker"],
            singleUse: true,
            policy: {
              mode: "grace_timer",
              graceSeconds: 60,
              quorum: 1,
              vetoAction: "dismiss",
            },
          })
          .catch(() => null)
      : null
    if (!poll)
      await deps.engine.proposals.attachSurfaceMessage(
        proposalId,
        sent.messageId
      )
  }

  return {
    find,
    submit: async (input, options = {}) => {
      const existing = await find(input.submissionId)
      if (existing) return { duplicate: true, proposalId: existing }

      let created:
        { readonly pageId: string; readonly notionUrl: string } | undefined
      if (isSandboxClient(deps.notion)) {
        try {
          created = await deps.notion.createGetInvolvedSubmission({
            respondentName: input.name,
            gatheringName: input.gatheringName || undefined,
            involvementTypes: input.involvementTypes,
            url: input.url,
            email: input.email,
            phone: input.phone,
            statusValue: "Pending",
            details: input.details,
          })
        } catch (err) {
          // Without a card, Notion is the only place anyone would see this sign-up.
          if (options.requireNotion || deps.onQueued) throw err
          console.error(
            "[submissions] failed to save sandbox Notion row:",
            err instanceof Error ? err.message : String(err)
          )
        }
      } else if (options.requireNotion || deps.onQueued) {
        throw new Error("No sandbox sign-ups database is configured.")
      }

      if (deps.onQueued) {
        const proposalId = `queue:${created!.pageId}`
        const reserved = await db.runCounted(
          "INSERT OR IGNORE INTO lesslonely_tally_submissions (submission_id, proposal_id, received_at) VALUES (?, ?, ?)",
          input.submissionId,
          proposalId,
          Date.now()
        )
        void (options.beforeCard?.() ?? Promise.resolve())
          .catch((err) =>
            console.error(
              "[submissions] beforeCard failed:",
              err instanceof Error ? err.message : String(err)
            )
          )
          .then(deps.onQueued)
        return {
          duplicate: reserved === 0,
          proposalId,
          notionPageId: created!.pageId,
        }
      }

      const proposal =
        await deps.engine.proposals.create<VibeCheckApprovalPayload>({
          kind: "vibe_check_approval",
          channelId: deps.channelId,
          summary: `Vibe check: ${input.name}${input.gatheringName ? ` (${input.gatheringName})` : ""}`,
          payload: {
            applicantName: input.name,
            ...(created ? { notionPageId: created.pageId } : {}),
            targetStatus: "Vibe Passed",
            notes:
              [
                input.gatheringName ? `Gathering: ${input.gatheringName}` : "",
                input.formName ? `Form: ${input.formName}` : "",
              ]
                .filter(Boolean)
                .join(" | ") || undefined,
          },
          requiredRoles: ["admin", "organizer", "vibe_checker"],
          requesterId:
            input.details?.source === "WhatsApp"
              ? "system:intake"
              : "system:tally",
        })

      const reserved = await db.runCounted(
        "INSERT OR IGNORE INTO lesslonely_tally_submissions (submission_id, proposal_id, received_at) VALUES (?, ?, ?)",
        input.submissionId,
        proposal.id,
        Date.now()
      )
      if (reserved === 0) {
        await deps.engine.proposals.markPostFailed(
          proposal.id,
          "Duplicate submission skipped."
        )
        return {
          duplicate: true,
          proposalId: (await find(input.submissionId)) ?? proposal.id,
        }
      }

      // The 60s Notion poller must not post this row a second time.
      if (created) {
        await db.run(
          "INSERT OR IGNORE INTO lesslonely_vibecheck_dispatched (page_id, proposal_id, dispatched_at) VALUES (?, ?, ?)",
          created.pageId,
          proposal.id,
          Date.now()
        )
      }

      // Sends are paced to look human, so callers never wait for the card.
      void (options.beforeCard?.() ?? Promise.resolve())
        .catch((err) =>
          console.error(
            "[submissions] beforeCard failed:",
            err instanceof Error ? err.message : String(err)
          )
        )
        .then(() =>
          postCard(input, proposal.id, created?.pageId, created?.notionUrl)
        )
        .catch((err) =>
          console.error(
            "[submissions] failed to post card:",
            err instanceof Error ? err.message : String(err)
          )
        )
      return {
        duplicate: false,
        proposalId: proposal.id,
        ...(created ? { notionPageId: created.pageId } : {}),
      }
    },
  }
}
