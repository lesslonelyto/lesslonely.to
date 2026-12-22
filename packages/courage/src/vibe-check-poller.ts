import type { AgentEngine, SurfaceAdapter } from "@agent-engine/core"
import type { LessLonelyNotionClient } from "./notion-client.ts"
import type { VibeCheckApprovalPayload } from "./tools.ts"
import { VIBE_CHECK_POLL_OPTIONS } from "./submissions.ts"

export type VibeCheckPollerOptions = {
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  readonly notion: LessLonelyNotionClient
  readonly opsChannelId: string
  /** Notion status value considered awaiting vibe check (default `"Pending"`). */
  readonly pendingStatus?: string
  /** True when 👍 approval will actually PATCH Notion to `Vibe Passed`; false posts a dry-run/read-only notice. */
  readonly writesEnabled?: boolean
  /** Max new triage cards posted per poll tick (default 3) so initial boot never floods `#ops`. */
  readonly maxDispatchesPerPoll?: number
  readonly now?: () => number
}

/**
 * Single-flight, crash-safe Notion poller for `Get Involved Form Submissions`:
 * - Watches for `Pending` submissions and posts a PII-safe triage card in `#ops` (omitting email/phone).
 * - Reserves proposal + dispatch row BEFORE sending (rolls back cleanly if send fails — zero orphans).
 * - Clears dispatch rows when a submission leaves `Pending` on Notion so re-opening works cleanly.
 */
export class VibeCheckDispatchPoller {
  private readonly pendingStatusNorm: string
  private readonly writesEnabled: boolean
  private readonly maxDispatchesPerPoll: number
  private readonly now: () => number
  private inFlight: Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> | null = null

  private constructor(private readonly options: VibeCheckPollerOptions) {
    this.pendingStatusNorm = (options.pendingStatus ?? "Pending")
      .trim()
      .toLowerCase()
    this.writesEnabled = options.writesEnabled === true
    this.maxDispatchesPerPoll = options.maxDispatchesPerPoll ?? 3
    this.now = options.now ?? Date.now
  }

  static async open(
    options: VibeCheckPollerOptions
  ): Promise<VibeCheckDispatchPoller> {
    await options.engine.database.exec(`
      CREATE TABLE IF NOT EXISTS lesslonely_vibecheck_dispatched (
        page_id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        dispatched_at INTEGER NOT NULL
      ) STRICT;
    `)
    return new VibeCheckDispatchPoller(options)
  }

  pollOnce(): Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.runPoll().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async runPoll(): Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> {
    const all = await this.options.notion.listGetInvolvedSubmissions()
    const pending = all.filter(
      (s) => (s.status ?? "").trim().toLowerCase() === this.pendingStatusNorm
    )
    const pendingIds = new Set(pending.map((s) => s.notionId))

    const tracked = await this.options.engine.database.all<{ page_id: string }>(
      "SELECT page_id FROM lesslonely_vibecheck_dispatched"
    )
    let cleared = 0
    for (const row of tracked) {
      if (!pendingIds.has(row.page_id)) {
        await this.options.engine.database.run(
          "DELETE FROM lesslonely_vibecheck_dispatched WHERE page_id = ?",
          row.page_id
        )
        cleared += 1
      }
    }

    const dispatched: string[] = []
    for (const sub of pending) {
      if (dispatched.length >= this.maxDispatchesPerPoll) break

      const existing = await this.options.engine.database.get<{
        proposal_id: string
      }>(
        "SELECT proposal_id FROM lesslonely_vibecheck_dispatched WHERE page_id = ?",
        sub.notionId
      )
      if (existing) continue

      const name = sub.respondentName || "(Untitled)"
      const proposal =
        await this.options.engine.proposals.create<VibeCheckApprovalPayload>({
          kind: "vibe_check_approval",
          channelId: this.options.opsChannelId,
          summary: `Vibe check: ${name}${sub.gatheringName ? ` (${sub.gatheringName})` : ""}`,
          payload: {
            applicantName: name,
            notionPageId: sub.notionId,
            targetStatus: "Vibe Passed",
            notes: sub.gatheringName
              ? `Gathering: ${sub.gatheringName}`
              : undefined,
          },
          requiredRoles: ["admin", "organizer", "vibe_checker"],
          requesterId: "system:notion-vibecheck",
        })

      const reserved = await this.options.engine.database.runCounted(
        `INSERT OR IGNORE INTO lesslonely_vibecheck_dispatched (page_id, proposal_id, dispatched_at)
         VALUES (?, ?, ?)`,
        sub.notionId,
        proposal.id,
        this.now()
      )
      if (reserved === 0) {
        await this.options.engine.proposals.markPostFailed(
          proposal.id,
          "Duplicate vibe-check reservation skipped."
        )
        continue
      }

      const hasPoll = Boolean(this.options.surface.sendPoll)
      const actionLine = hasPoll
        ? null
        : this.writesEnabled
          ? "Once you've met them on Google Meet, tap 👍 to mark them *Vibe Passed* (or 👎 to dismiss)."
          : "Once you've met them on Google Meet, tap 👍 to log approval (read-only mode), or 👎 to dismiss."

      const details = [
        sub.gatheringName ? `Gathering: *${sub.gatheringName}*` : null,
        sub.involvementTypes.length > 0
          ? `Looking to: ${sub.involvementTypes.join(", ")}`
          : null,
      ].filter(Boolean)

      const links = [sub.url, sub.notionUrl].filter(Boolean)

      const msgText = [
        `👋 *New host wants to join:* ${name}`,
        details.length > 0 ? details.join("\n") : null,
        links.join("\n"),
        actionLine,
      ]
        .filter(Boolean)
        .join("\n\n")

      try {
        const sent = await this.options.surface.sendMessage({
          channelId: this.options.opsChannelId,
          text: msgText,
        })
        await this.options.engine.interactive.bindMessageContext({
          channelId: this.options.opsChannelId,
          messageId: sent.messageId,
          kind: "vibe_check",
          entityId: sub.notionId,
          label: name,
          metadata: {
            gatheringName: sub.gatheringName,
            notionUrl: sub.notionUrl,
            proposalId: proposal.id,
          },
        })
        let pollPosted = false
        if (hasPoll) {
          const posted = await this.options.engine.interactive
            .postActionPoll(this.options.surface, {
              channelId: this.options.opsChannelId,
              kind: "lesslonely:vibe_check_menu",
              question: `${name} · vibe check (60s undo)`,
              options: [...VIBE_CHECK_POLL_OPTIONS],
              payload: {
                pageId: sub.notionId,
                applicantName: name,
                gatheringName: sub.gatheringName || undefined,
                proposalId: proposal.id,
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
          pollPosted = Boolean(posted)
        }
        // Only attach instant 👍 proposal reaction when no grace-timer Poll was posted (prevents bypassing 60s undo!)
        if (!pollPosted) {
          await this.options.engine.proposals.attachSurfaceMessage(
            proposal.id,
            sent.messageId
          )
        }
        dispatched.push(sub.notionId)
      } catch (error) {
        await this.options.engine.proposals.markPostFailed(
          proposal.id,
          error instanceof Error ? error.message : String(error)
        )
        await this.options.engine.database.run(
          "DELETE FROM lesslonely_vibecheck_dispatched WHERE page_id = ? AND proposal_id = ?",
          sub.notionId,
          proposal.id
        )
        throw error
      }
    }

    return { dispatched, cleared }
  }
}
