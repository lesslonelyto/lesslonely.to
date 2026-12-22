import { hasAnyRole } from "./policy.ts"
import { sanitizeDisplayName } from "./redaction.ts"
import type {
  ChannelPolicy,
  InboundEvent,
  PersonRecord,
  Role,
  SurfaceAdapter,
} from "./types.ts"
import type { SqliteDatabase } from "@earendil-works/chord/sqlite"

export type PollOptionSpec = {
  readonly label: string
  readonly action: string
  /**
   * Read-only / utility option (e.g. "Show full error log")
   * that always runs immediately without changing ballots, quorum counts, or grace timers.
   */
  readonly instant?: boolean
}

export type PollTiebreaker = "ask_admin" | "status_quo"

export type PollPolicy =
  | {
      readonly mode: "instant"
    }
  | {
      readonly mode: "grace_timer"
      /** Seconds to wait before applying after reaching quorum (default 60). */
      readonly graceSeconds: number
      /** Unique authorized voters required to start the grace timer (default 1). */
      readonly quorum?: number
      /** Optional option action that cancels a pending timer (e.g. "dismiss", "leave", "cancel"). */
      readonly vetoAction?: string
    }
  | {
      readonly mode: "quorum"
      /** Unique authorized voters required on the same option to execute. */
      readonly quorum: number
      /** Optional option action that vetoes/cancels the poll. */
      readonly vetoAction?: string
      /** Votes needed on `vetoAction` to veto (default 1). */
      readonly vetoQuorum?: number
    }
  | {
      readonly mode: "timed"
      /** Unix ms timestamp when voting closes and winner/tiebreaker is evaluated. */
      readonly closesAt: number
      /** Minimum unique voters required for a valid result (default 1). */
      readonly minVotes?: number
      /** What happens on a tie at close (default `"ask_admin"`). */
      readonly tiebreaker?: PollTiebreaker
      /** Allow voters to select multiple options (default false). */
      readonly allowMultiSelect?: boolean
    }

export type PollTallyEntry = {
  readonly action: string
  readonly label: string
  readonly count: number
  readonly voters: readonly string[]
}

export type ActionPollRecord<TPayload = Record<string, unknown>> = {
  readonly pollMessageId: string
  readonly channelId: string
  readonly kind: string
  readonly question: string
  readonly payload: TPayload
  readonly options: readonly PollOptionSpec[]
  readonly requiredRoles: readonly Role[]
  readonly singleUse: boolean
  readonly policy: PollPolicy
  readonly statusMessageId: string | null
  readonly pendingAction: string | null
  readonly pendingBy: PersonRecord | null
  readonly pendingExecuteAt: number | null
  readonly closesAt: number | null
  readonly status: "open" | "resolved" | "expired"
  readonly createdAt: number
  readonly expiresAt: number
  readonly resolvedBy: string | null
  readonly resolvedAction: string | null
}

export type PollActionHandler<TPayload = Record<string, unknown>> = (ctx: {
  readonly poll: ActionPollRecord<TPayload>
  readonly action: string
  readonly selectedLabel: string
  readonly voter: PersonRecord
  readonly channel: ChannelPolicy
  readonly tally?: readonly PollTallyEntry[]
  readonly totalVoters?: number
}) => Promise<void>

export type BoundMessageContext = {
  readonly channelId: string
  readonly messageId: string
  readonly kind: string
  readonly entityId: string
  readonly label: string
  readonly metadata: Record<string, unknown>
  readonly createdAt: number
}

type PollRow = {
  poll_message_id: string
  channel_id: string
  kind: string
  question?: string | null
  payload_json: string
  options_json: string
  required_roles_json: string
  single_use: number
  policy_json?: string | null
  status_message_id?: string | null
  pending_action?: string | null
  pending_by_json?: string | null
  pending_execute_at?: number | null
  closes_at?: number | null
  status: "open" | "resolved" | "expired"
  created_at: number
  expires_at: number
  resolved_by: string | null
  resolved_action: string | null
}

type VoteRow = {
  poll_message_id: string
  voter_id: string
  voter_name: string
  actions_json: string
  updated_at: number
}

type ContextRow = {
  channel_id: string
  message_id: string
  kind: string
  entity_id: string
  label: string
  metadata_json: string
  created_at: number
}

const DEFAULT_POLL_TTL_MS = 72 * 60 * 60_000

export function formatDurationShort(seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  if (s < 60) return `${s}s`
  const mins = Math.round(s / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`
  const days = Math.floor(hrs / 24)
  const remHrs = hrs % 24
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`
}

function parsePolicy(raw?: string | null): PollPolicy {
  if (!raw) return { mode: "instant" }
  try {
    const parsed = JSON.parse(raw) as PollPolicy
    if (parsed && typeof parsed.mode === "string") return parsed
  } catch {
    // fall through
  }
  return { mode: "instant" }
}

function mapPollRow<TPayload>(row: PollRow): ActionPollRecord<TPayload> {
  let pendingBy: PersonRecord | null = null
  if (row.pending_by_json) {
    try {
      pendingBy = JSON.parse(row.pending_by_json) as PersonRecord
    } catch {
      pendingBy = null
    }
  }
  return {
    pollMessageId: row.poll_message_id,
    channelId: row.channel_id,
    kind: row.kind,
    question: row.question ?? "",
    payload: JSON.parse(row.payload_json) as TPayload,
    options: JSON.parse(row.options_json) as PollOptionSpec[],
    requiredRoles: JSON.parse(row.required_roles_json) as Role[],
    singleUse: row.single_use === 1,
    policy: parsePolicy(row.policy_json),
    statusMessageId: row.status_message_id ?? null,
    pendingAction: row.pending_action ?? null,
    pendingBy,
    pendingExecuteAt: row.pending_execute_at ?? null,
    closesAt: row.closes_at ?? null,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    resolvedBy: row.resolved_by,
    resolvedAction: row.resolved_action,
  }
}

/**
 * Generic interactive UI & governance state for tap-first messaging surfaces:
 * - Action Polls with 4 reusable voting policies (`instant`, `grace_timer`, `quorum`, `timed` + tiebreakers)
 * - Per-voter live ballot tracking (`engine_poll_votes`) so WhatsApp vote-switches & un-votes recalculate cleanly
 * - Durable timer ticking (`tickPolls`) surviving restarts
 * - Message Context Binding (`engine_message_contexts`) so swipe-replying resolves entities with zero IDs typed
 */
export class InteractiveStore {
  private readonly pollHandlers = new Map<string, PollActionHandler<any>>()

  private constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    now: () => number = Date.now
  ): Promise<InteractiveStore> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_action_polls (
        poll_message_id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        question TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        options_json TEXT NOT NULL,
        required_roles_json TEXT NOT NULL,
        single_use INTEGER NOT NULL DEFAULT 1,
        policy_json TEXT NOT NULL DEFAULT '{"mode":"instant"}',
        status_message_id TEXT,
        pending_action TEXT,
        pending_by_json TEXT,
        pending_execute_at INTEGER,
        closes_at INTEGER,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'expired')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        resolved_by TEXT,
        resolved_action TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_action_polls_channel ON engine_action_polls(channel_id, status);

      CREATE TABLE IF NOT EXISTS engine_poll_votes (
        poll_message_id TEXT NOT NULL,
        voter_id TEXT NOT NULL,
        voter_name TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (poll_message_id, voter_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS engine_message_contexts (
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        label TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (channel_id, message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_msg_ctx_created ON engine_message_contexts(created_at);
    `)

    // Forward-safe migrations for databases created before voting policies existed
    const cols = await db.all<{ name: string }>(
      "PRAGMA table_info(engine_action_polls)"
    )
    const colNames = new Set(cols.map((c) => c.name))
    const migrations: ReadonlyArray<[string, string]> = [
      [
        "question",
        "ALTER TABLE engine_action_polls ADD COLUMN question TEXT NOT NULL DEFAULT ''",
      ],
      [
        "policy_json",
        `ALTER TABLE engine_action_polls ADD COLUMN policy_json TEXT NOT NULL DEFAULT '{"mode":"instant"}'`,
      ],
      [
        "status_message_id",
        "ALTER TABLE engine_action_polls ADD COLUMN status_message_id TEXT",
      ],
      [
        "pending_action",
        "ALTER TABLE engine_action_polls ADD COLUMN pending_action TEXT",
      ],
      [
        "pending_by_json",
        "ALTER TABLE engine_action_polls ADD COLUMN pending_by_json TEXT",
      ],
      [
        "pending_execute_at",
        "ALTER TABLE engine_action_polls ADD COLUMN pending_execute_at INTEGER",
      ],
      [
        "closes_at",
        "ALTER TABLE engine_action_polls ADD COLUMN closes_at INTEGER",
      ],
    ]
    for (const [col, sql] of migrations) {
      if (!colNames.has(col)) {
        await db.exec(sql)
      }
    }

    return new InteractiveStore(db, now)
  }

  registerPollHandler<TPayload = Record<string, unknown>>(
    kind: string,
    handler: PollActionHandler<TPayload>
  ): void {
    this.pollHandlers.set(kind, handler)
  }

  /**
   * Sends a native Poll through `surface.sendPoll` and persists its voting policy & routing table.
   * Returns `null` cleanly when the surface does not support polls.
   */
  async postActionPoll<TPayload = Record<string, unknown>>(
    surface: SurfaceAdapter,
    input: {
      readonly channelId: string
      readonly kind: string
      readonly question: string
      readonly options: readonly PollOptionSpec[]
      readonly payload: TPayload
      readonly requiredRoles: readonly Role[]
      readonly singleUse?: boolean
      readonly policy?: PollPolicy
      readonly ttlMs?: number
    }
  ): Promise<ActionPollRecord<TPayload> | null> {
    if (!surface.sendPoll) return null
    if (input.options.length < 2)
      throw new Error("Action poll requires at least 2 options.")
    const policy: PollPolicy = input.policy ?? { mode: "instant" }
    const allowMultiSelect =
      policy.mode === "timed" && policy.allowMultiSelect === true
    const sent = await surface.sendPoll({
      channelId: input.channelId,
      question: input.question,
      options: input.options.map((o) => o.label),
      selectableCount: allowMultiSelect ? input.options.length : 1,
    })
    const createdAt = this.now()
    const closesAt = policy.mode === "timed" ? policy.closesAt : null
    const expiresAt = closesAt
      ? Math.max(
          closesAt + 24 * 60 * 60_000,
          createdAt + (input.ttlMs ?? DEFAULT_POLL_TTL_MS)
        )
      : createdAt + (input.ttlMs ?? DEFAULT_POLL_TTL_MS)

    await this.db.run(
      `INSERT OR REPLACE INTO engine_action_polls (
        poll_message_id, channel_id, kind, question, payload_json, options_json,
        required_roles_json, single_use, policy_json, closes_at, status, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      sent.messageId,
      input.channelId,
      input.kind,
      input.question,
      JSON.stringify(input.payload),
      JSON.stringify(input.options),
      JSON.stringify(input.requiredRoles),
      input.singleUse === false ? 0 : 1,
      JSON.stringify(policy),
      closesAt,
      createdAt,
      expiresAt
    )
    const row = await this.db.get<PollRow>(
      "SELECT * FROM engine_action_polls WHERE poll_message_id = ?",
      sent.messageId
    )
    return mapPollRow<TPayload>(row!)
  }

  async getPoll<TPayload = Record<string, unknown>>(
    pollMessageId: string
  ): Promise<ActionPollRecord<TPayload> | null> {
    const row = await this.db.get<PollRow>(
      "SELECT * FROM engine_action_polls WHERE poll_message_id = ?",
      pollMessageId
    )
    return row ? mapPollRow<TPayload>(row) : null
  }

  async getTally(
    pollMessageId: string,
    options: readonly PollOptionSpec[]
  ): Promise<{
    readonly tally: PollTallyEntry[]
    readonly totalVoters: number
  }> {
    const rows = await this.db.all<VoteRow>(
      "SELECT * FROM engine_poll_votes WHERE poll_message_id = ? ORDER BY updated_at ASC",
      pollMessageId
    )
    const byAction = new Map<string, string[]>()
    for (const opt of options) {
      if (!opt.instant) byAction.set(opt.action, [])
    }
    let totalVoters = 0
    for (const row of rows) {
      const actions = JSON.parse(row.actions_json) as string[]
      if (actions.length === 0) continue
      totalVoters += 1
      for (const act of new Set(actions)) {
        const list = byAction.get(act)
        if (list) list.push(row.voter_name)
      }
    }
    const tally: PollTallyEntry[] = options
      .filter((o) => !o.instant)
      .map((o) => {
        const voters = byAction.get(o.action) ?? []
        return {
          action: o.action,
          label: o.label,
          count: voters.length,
          voters,
        }
      })
    return { tally, totalVoters }
  }

  private async upsertStatusBubble(
    surface: SurfaceAdapter | undefined,
    poll: ActionPollRecord<any>,
    text: string
  ): Promise<string | null> {
    if (!surface) return poll.statusMessageId
    if (poll.statusMessageId && surface.editMessage) {
      try {
        const edited = await surface.editMessage({
          channelId: poll.channelId,
          messageId: poll.statusMessageId,
          text,
        })
        if (edited.messageId && edited.messageId !== poll.statusMessageId) {
          await this.db.run(
            "UPDATE engine_action_polls SET status_message_id = ? WHERE poll_message_id = ?",
            edited.messageId,
            poll.pollMessageId
          )
        }
        return edited.messageId
      } catch {
        // fallback to sending fresh bubble
      }
    }
    const sent = await surface
      .sendMessage({ channelId: poll.channelId, text })
      .catch(() => null)
    if (sent?.messageId) {
      await this.db.run(
        "UPDATE engine_action_polls SET status_message_id = ? WHERE poll_message_id = ?",
        sent.messageId,
        poll.pollMessageId
      )
      return sent.messageId
    }
    return poll.statusMessageId
  }

  async handlePollVote(
    event: InboundEvent,
    voter: PersonRecord,
    channel: ChannelPolicy,
    surface?: SurfaceAdapter
  ): Promise<{
    readonly handled: boolean
    readonly pollId?: string
    readonly outcome?: string
  }> {
    if (!event.targetMessageId || !Array.isArray(event.pollOptions)) {
      return { handled: false }
    }
    const row = await this.db.get<PollRow>(
      "SELECT * FROM engine_action_polls WHERE poll_message_id = ? AND channel_id = ?",
      event.targetMessageId,
      event.channelId
    )
    if (!row) return { handled: false }

    const poll = mapPollRow(row)
    if (poll.status !== "open") {
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: `already_${poll.status}`,
      }
    }
    if (this.now() > poll.expiresAt) {
      await this.db.run(
        "UPDATE engine_action_polls SET status = 'expired' WHERE poll_message_id = ?",
        poll.pollMessageId
      )
      return { handled: true, pollId: poll.pollMessageId, outcome: "expired" }
    }
    if (poll.policy.mode === "timed" && this.now() >= poll.policy.closesAt) {
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: "closing_soon",
      }
    }
    if (!hasAnyRole(voter, poll.requiredRoles, { failClosedOnEmpty: true })) {
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: "unauthorized",
      }
    }

    const matchedSpecs = event.pollOptions
      .map((label) =>
        poll.options.find(
          (o) => o.label.trim().toLowerCase() === label.trim().toLowerCase()
        )
      )
      .filter((spec): spec is PollOptionSpec => Boolean(spec))

    // Step A: Instant utility option (read-only info button like "Show error log")
    // Runs immediately without disturbing ballots or active timers.
    if (matchedSpecs.length === 1 && matchedSpecs[0]!.instant === true) {
      const spec = matchedSpecs[0]!
      const handler = this.pollHandlers.get(poll.kind)
      if (!handler) {
        return {
          handled: true,
          pollId: poll.pollMessageId,
          outcome: "no_handler",
        }
      }
      await handler({
        poll,
        action: spec.action,
        selectedLabel: spec.label,
        voter,
        channel,
      })
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: `instant:${spec.action}`,
      }
    }

    const voteActions = matchedSpecs
      .filter((s) => !s.instant)
      .map((s) => s.action)
    const voterName = sanitizeDisplayName(voter.displayName)

    // Step B: Update this voter's live ballot (supports vote switching & un-voting cleanly)
    if (voteActions.length === 0) {
      await this.db.run(
        "DELETE FROM engine_poll_votes WHERE poll_message_id = ? AND voter_id = ?",
        poll.pollMessageId,
        voter.id
      )
    } else {
      await this.db.run(
        `INSERT OR REPLACE INTO engine_poll_votes (poll_message_id, voter_id, voter_name, actions_json, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        poll.pollMessageId,
        voter.id,
        voterName,
        JSON.stringify(voteActions),
        this.now()
      )
    }

    const { tally, totalVoters } = await this.getTally(
      poll.pollMessageId,
      poll.options
    )
    const policy = poll.policy

    // Mode 1: Instant 1-tap action
    if (policy.mode === "instant") {
      if (voteActions.length === 0) {
        return { handled: true, pollId: poll.pollMessageId, outcome: "unvoted" }
      }
      const picked = matchedSpecs.find((s) => !s.instant)!
      const handler = this.pollHandlers.get(poll.kind)
      if (!handler) {
        return {
          handled: true,
          pollId: poll.pollMessageId,
          outcome: "no_handler",
        }
      }
      if (poll.singleUse) {
        const claimed = await this.db.runCounted(
          "UPDATE engine_action_polls SET status = 'resolved', resolved_by = ?, resolved_action = ? WHERE poll_message_id = ? AND status = 'open'",
          voter.id,
          picked.action,
          poll.pollMessageId
        )
        if (claimed === 0) {
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "already_resolved",
          }
        }
      }
      await handler({
        poll,
        action: picked.action,
        selectedLabel: picked.label,
        voter,
        channel,
        tally,
        totalVoters,
      })
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: `action:${picked.action}`,
      }
    }

    // Mode 2: Lazy Consensus / Grace Timer (1+ votes starts countdown; un-vote or veto cancels before applying)
    if (policy.mode === "grace_timer") {
      const vetoAction = policy.vetoAction
      if (vetoAction && voteActions.includes(vetoAction)) {
        if (poll.pendingAction) {
          // Cancel the pending countdown before anything runs
          await this.db.run(
            "UPDATE engine_action_polls SET pending_action = NULL, pending_by_json = NULL, pending_execute_at = NULL WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          await this.db.run(
            "DELETE FROM engine_poll_votes WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          await this.upsertStatusBubble(
            surface,
            poll,
            `↩️ *${voterName}* cancelled that before anything ran.`
          )
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "grace_cancelled",
          }
        }
        // No timer was running — run the veto/dismiss action cleanly right away
        const vetoSpec = poll.options.find((o) => o.action === vetoAction)
        const handler = this.pollHandlers.get(poll.kind)
        if (poll.singleUse) {
          const claimed = await this.db.runCounted(
            "UPDATE engine_action_polls SET status = 'resolved', resolved_by = ?, resolved_action = ? WHERE poll_message_id = ? AND status = 'open'",
            voter.id,
            vetoAction,
            poll.pollMessageId
          )
          if (claimed === 0) {
            return {
              handled: true,
              pollId: poll.pollMessageId,
              outcome: "already_resolved",
            }
          }
        }
        if (handler && vetoSpec) {
          await handler({
            poll,
            action: vetoAction,
            selectedLabel: vetoSpec.label,
            voter,
            channel,
            tally,
            totalVoters,
          })
        }
        return {
          handled: true,
          pollId: poll.pollMessageId,
          outcome: `action:${vetoAction}`,
        }
      }

      const quorum = Math.max(1, policy.quorum ?? 1)
      const nonVetoLeader = tally
        .filter((t) => t.action !== vetoAction && t.count >= quorum)
        .sort((a, b) => b.count - a.count)[0]

      if (!nonVetoLeader) {
        // Voter un-voted (or ballot dropped below quorum) during countdown -> cancel cleanly!
        if (poll.pendingAction) {
          await this.db.run(
            "UPDATE engine_action_polls SET pending_action = NULL, pending_by_json = NULL, pending_execute_at = NULL WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          await this.upsertStatusBubble(
            surface,
            poll,
            `↩️ *${voterName}* un-voted — cancelled before applying.`
          )
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "grace_unvoted",
          }
        }
        return {
          handled: true,
          pollId: poll.pollMessageId,
          outcome: "vote_recorded",
        }
      }

      const vetoLabel = vetoAction
        ? poll.options.find((o) => o.action === vetoAction)?.label
        : undefined
      const graceSeconds = Math.max(5, policy.graceSeconds)
      const executeAt =
        poll.pendingAction === nonVetoLeader.action && poll.pendingExecuteAt
          ? poll.pendingExecuteAt
          : this.now() + graceSeconds * 1000
      const remainingSec = Math.max(
        1,
        Math.ceil((executeAt - this.now()) / 1000)
      )

      await this.db.run(
        `UPDATE engine_action_polls
         SET pending_action = ?, pending_by_json = ?, pending_execute_at = ?
         WHERE poll_message_id = ? AND status = 'open'`,
        nonVetoLeader.action,
        JSON.stringify({
          id: voter.id,
          displayName: voterName,
          roles: voter.roles,
          aliases: voter.aliases,
        }),
        executeAt,
        poll.pollMessageId
      )

      await this.upsertStatusBubble(
        surface,
        poll,
        [
          `⏳ *${nonVetoLeader.voters.join(", ")}* picked *${nonVetoLeader.label}*`,
          `Applying in ${formatDurationShort(remainingSec)}. Un-vote${vetoLabel ? ` or tap *${vetoLabel}*` : ""} to cancel.`,
        ].join("\n")
      )
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: `grace_pending:${nonVetoLeader.action}`,
      }
    }

    // Mode 3: Multi-voter Quorum (M-of-N votes required before executing)
    if (policy.mode === "quorum") {
      const vetoAction = policy.vetoAction
      const vetoQuorum = Math.max(1, policy.vetoQuorum ?? 1)
      if (vetoAction) {
        const vetoEntry = tally.find((t) => t.action === vetoAction)
        if (vetoEntry && vetoEntry.count >= vetoQuorum) {
          const claimed = await this.db.runCounted(
            "UPDATE engine_action_polls SET status = 'resolved', resolved_by = ?, resolved_action = ? WHERE poll_message_id = ? AND status = 'open'",
            voter.id,
            `__vetoed__:${vetoAction}`,
            poll.pollMessageId
          )
          if (claimed === 0) {
            return {
              handled: true,
              pollId: poll.pollMessageId,
              outcome: "already_resolved",
            }
          }
          await this.upsertStatusBubble(
            surface,
            poll,
            `🚫 Vetoed by *${vetoEntry.voters.join(", ")}* — no action taken.`
          )
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "quorum_vetoed",
          }
        }
      }

      const required = Math.max(1, policy.quorum)
      const winner = tally
        .filter((t) => t.action !== vetoAction && t.count >= required)
        .sort((a, b) => b.count - a.count)[0]

      if (winner) {
        const claimed = await this.db.runCounted(
          "UPDATE engine_action_polls SET status = 'resolved', resolved_by = ?, resolved_action = ? WHERE poll_message_id = ? AND status = 'open'",
          voter.id,
          winner.action,
          poll.pollMessageId
        )
        if (claimed === 0) {
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "already_resolved",
          }
        }
        const handler = this.pollHandlers.get(poll.kind)
        try {
          if (handler) {
            await handler({
              poll,
              action: winner.action,
              selectedLabel: winner.label,
              voter,
              channel,
              tally,
              totalVoters,
            })
          }
          await this.upsertStatusBubble(
            surface,
            poll,
            `✅ *Quorum reached* (${winner.count}/${required}: ${winner.voters.join(", ")}) — *${winner.label}*`
          )
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: `quorum_reached:${winner.action}`,
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          await this.db.run(
            "UPDATE engine_action_polls SET status = 'open', resolved_by = NULL, resolved_action = NULL WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          await this.upsertStatusBubble(
            surface,
            poll,
            `⚠️ Quorum reached for *${winner.label}*, but applying failed: ${msg.slice(0, 180)}`
          )
          return {
            handled: true,
            pollId: poll.pollMessageId,
            outcome: "handler_failed",
          }
        }
      }

      const leader = tally
        .filter((t) => t.action !== vetoAction && t.count > 0)
        .sort((a, b) => b.count - a.count)[0]
      const statusText = leader
        ? `🗳️ *${leader.count}/${required} votes* for *${leader.label}* (${leader.voters.join(", ")}) — waiting for ${required - leader.count} more.`
        : `🗳️ No votes yet (0/${required} needed).`
      await this.upsertStatusBubble(surface, poll, statusText)
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: "quorum_waiting",
      }
    }

    // Mode 4: Timed Poll (collects live votes until closesAt, then resolves winner or tiebreaker in tickPolls)
    if (policy.mode === "timed") {
      const remainingSec = Math.max(
        0,
        Math.ceil((policy.closesAt - this.now()) / 1000)
      )
      if (remainingSec === 0) {
        return {
          handled: true,
          pollId: poll.pollMessageId,
          outcome: "closing_soon",
        }
      }
      const tallyLines = tally
        .filter((t) => t.count > 0)
        .sort((a, b) => b.count - a.count)
        .map((t) => `• ${t.label}: ${t.count} (${t.voters.join(", ")})`)
      const header = `🗳️ *Live tally* (${totalVoters} ${totalVoters === 1 ? "vote" : "votes"} · closes in ${formatDurationShort(remainingSec)})`
      await this.upsertStatusBubble(
        surface,
        poll,
        tallyLines.length > 0
          ? `${header}\n${tallyLines.join("\n")}`
          : `${header}\nNo votes yet.`
      )
      return {
        handled: true,
        pollId: poll.pollMessageId,
        outcome: "timed_vote_recorded",
      }
    }

    return { handled: false }
  }

  /**
   * Durable 15s ticker: executes elapsed `grace_timer` actions and closes expired `timed` polls
   * (applying `minVotes` and `tiebreaker: "ask_admin" | "status_quo"`).
   */
  async tickPolls(
    surface: SurfaceAdapter,
    channels: ReadonlyMap<string, ChannelPolicy>
  ): Promise<{
    readonly executed: string[]
    readonly closed: string[]
    readonly errors: string[]
  }> {
    const now = this.now()
    const executed: string[] = []
    const closed: string[] = []
    const errors: string[] = []

    // 1. Due grace timers
    const dueGrace = await this.db.all<PollRow>(
      `SELECT * FROM engine_action_polls
       WHERE status = 'open' AND pending_action IS NOT NULL AND pending_execute_at IS NOT NULL AND pending_execute_at <= ?
       ORDER BY pending_execute_at ASC`,
      now
    )
    for (const row of dueGrace) {
      const poll = mapPollRow(row)
      const channel = channels.get(poll.channelId)
      if (!channel || !poll.pendingAction) continue
      const action = poll.pendingAction
      const spec = poll.options.find((o) => o.action === action)
      const voter: PersonRecord = poll.pendingBy ?? {
        id: "system:poll",
        displayName: "Organizer",
        roles: [...poll.requiredRoles],
        aliases: [],
      }
      const claimed = await this.db.runCounted(
        `UPDATE engine_action_polls
         SET status = CASE WHEN single_use = 1 THEN 'resolved' ELSE 'open' END,
             resolved_by = ?,
             resolved_action = ?,
             pending_action = NULL,
             pending_by_json = NULL,
             pending_execute_at = NULL
         WHERE poll_message_id = ? AND status = 'open' AND pending_action = ?`,
        voter.id,
        action,
        poll.pollMessageId,
        action
      )
      if (claimed === 0) continue

      try {
        const { tally, totalVoters } = await this.getTally(
          poll.pollMessageId,
          poll.options
        )
        const handler = this.pollHandlers.get(poll.kind)
        if (handler && spec) {
          await handler({
            poll,
            action,
            selectedLabel: spec.label,
            voter,
            channel,
            tally,
            totalVoters,
          })
        }
        // Clear ballots if reusable poll so a subsequent vote starts clean
        if (!poll.singleUse) {
          await this.db.run(
            "DELETE FROM engine_poll_votes WHERE poll_message_id = ?",
            poll.pollMessageId
          )
        }
        await this.upsertStatusBubble(
          surface,
          poll,
          `✅ *${spec?.label ?? action}* — confirmed by ${voter.displayName}.`
        )
        executed.push(poll.pollMessageId)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // Re-open on failure so the action isn't silently lost after claiming
        await this.db.run(
          "UPDATE engine_action_polls SET status = 'open', resolved_by = NULL, resolved_action = NULL WHERE poll_message_id = ?",
          poll.pollMessageId
        )
        await this.upsertStatusBubble(
          surface,
          poll,
          `⚠️ Couldn't apply *${spec?.label ?? action}*: ${msg.slice(0, 180)}`
        )
        errors.push(`grace:${poll.pollMessageId}:${msg}`)
      }
    }

    // 2. Due timed polls
    const dueTimed = await this.db.all<PollRow>(
      `SELECT * FROM engine_action_polls
       WHERE status = 'open' AND closes_at IS NOT NULL AND closes_at <= ?
       ORDER BY closes_at ASC`,
      now
    )
    for (const row of dueTimed) {
      const poll = mapPollRow(row)
      const channel = channels.get(poll.channelId)
      if (!channel || poll.policy.mode !== "timed") continue
      const claimed = await this.db.runCounted(
        "UPDATE engine_action_polls SET status = 'resolved', resolved_by = 'system:timer' WHERE poll_message_id = ? AND status = 'open'",
        poll.pollMessageId
      )
      if (claimed === 0) continue

      try {
        const { tally, totalVoters } = await this.getTally(
          poll.pollMessageId,
          poll.options
        )
        const minVotes = Math.max(1, poll.policy.minVotes ?? 1)
        const tiebreaker: PollTiebreaker = poll.policy.tiebreaker ?? "ask_admin"

        if (totalVoters < minVotes) {
          await this.db.run(
            "UPDATE engine_action_polls SET resolved_action = '__no_quorum__' WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          await this.upsertStatusBubble(
            surface,
            poll,
            `⏱️ *Poll closed:* ${poll.question}\n\nNot enough votes (${totalVoters}/${minVotes} needed). No action taken.`
          )
          closed.push(poll.pollMessageId)
          continue
        }

        const sorted = [...tally].sort((a, b) => b.count - a.count)
        const maxCount = sorted[0]?.count ?? 0
        const winners = sorted.filter(
          (t) => t.count === maxCount && maxCount > 0
        )

        if (winners.length > 1) {
          await this.db.run(
            "UPDATE engine_action_polls SET resolved_action = '__tied__' WHERE poll_message_id = ?",
            poll.pollMessageId
          )
          const tiedList = winners.map((w) => `*${w.label}*`).join(" vs ")
          const nextStep =
            tiebreaker === "status_quo"
              ? "Tiebreaker is status quo, so keeping things as they are."
              : "Organizers: swipe-reply here to break the tie or ask me to start a quick runoff."
          const msgId = await this.upsertStatusBubble(
            surface,
            poll,
            `⚖️ *Poll tied:* ${poll.question}\n\n${tiedList} (${maxCount} ${maxCount === 1 ? "vote" : "votes"} each).\n\n${nextStep}`
          )
          if (msgId) {
            await this.bindMessageContext({
              channelId: poll.channelId,
              messageId: msgId,
              kind: "tied_poll",
              entityId: poll.pollMessageId,
              label: poll.question,
              metadata: {
                tiedOptions: winners.map((w) => w.label),
                maxCount,
                totalVoters,
              },
            })
          }
          closed.push(poll.pollMessageId)
          continue
        }

        const winner = winners[0]!
        await this.db.run(
          "UPDATE engine_action_polls SET resolved_action = ? WHERE poll_message_id = ?",
          winner.action,
          poll.pollMessageId
        )
        const breakdown = sorted
          .filter((t) => t.count > 0)
          .map((t) => `• ${t.label}: ${t.count}`)
          .join("\n")
        const handler = this.pollHandlers.get(poll.kind)
        if (handler) {
          await this.upsertStatusBubble(
            surface,
            poll,
            `🏆 *Poll closed:* ${poll.question}\n\nWinner: *${winner.label}* (${winner.count} of ${totalVoters} ${totalVoters === 1 ? "vote" : "votes"})`
          )
          await handler({
            poll,
            action: winner.action,
            selectedLabel: winner.label,
            voter: {
              id: "system:poll",
              displayName: winner.voters.join(", ") || "Group vote",
              roles: [...poll.requiredRoles],
              aliases: [],
            },
            channel,
            tally,
            totalVoters,
          })
        } else {
          await this.upsertStatusBubble(
            surface,
            poll,
            [
              `🏆 *Poll closed:* ${poll.question}`,
              `Winner: *${winner.label}* (${winner.count} of ${totalVoters} ${totalVoters === 1 ? "vote" : "votes"})`,
              breakdown,
            ]
              .filter(Boolean)
              .join("\n\n")
          )
        }
        closed.push(poll.pollMessageId)
      } catch (err) {
        errors.push(
          `timed:${poll.pollMessageId}:${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    return { executed, closed, errors }
  }

  /** Binds a bot message ID to a domain entity so swipe-replying to that bubble needs zero IDs. */
  async bindMessageContext(input: {
    readonly channelId: string
    readonly messageId: string
    readonly kind: string
    readonly entityId: string
    readonly label: string
    readonly metadata?: Record<string, unknown>
  }): Promise<void> {
    await this.db.run(
      `INSERT OR REPLACE INTO engine_message_contexts (
        channel_id, message_id, kind, entity_id, label, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.channelId,
      input.messageId,
      input.kind,
      input.entityId,
      input.label.slice(0, 200),
      JSON.stringify(input.metadata ?? {}),
      this.now()
    )
  }

  async getMessageContext(
    channelId: string,
    messageId: string
  ): Promise<BoundMessageContext | null> {
    const row = await this.db.get<ContextRow>(
      "SELECT * FROM engine_message_contexts WHERE channel_id = ? AND message_id = ?",
      channelId,
      messageId
    )
    if (!row) return null
    return {
      channelId: row.channel_id,
      messageId: row.message_id,
      kind: row.kind,
      entityId: row.entity_id,
      label: row.label,
      metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }
  }
}
