import { createHash, randomUUID } from "node:crypto"
import type { SqliteDatabase } from "@earendil-works/chord/sqlite"
import { hasAnyRole } from "./policy.ts"
import type { PersonRecord, Role } from "./types.ts"

export type ProposalStatus =
  | "proposed"
  | "approved"
  | "applying"
  | "applied"
  | "partial"
  | "cancelled"
  | "failed"
  | "expired"

const TRANSITIONS: Readonly<Record<ProposalStatus, readonly ProposalStatus[]>> =
  {
    proposed: ["approved", "cancelled", "expired", "failed"],
    approved: ["applying", "failed"],
    applying: ["applied", "partial", "failed"],
    applied: [],
    partial: [],
    cancelled: [],
    failed: [],
    expired: [],
  }

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`
}

export function computeActionHash(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex")
}

export type ProposalRecord<TPayload = Record<string, unknown>> = {
  readonly id: string
  readonly kind: string
  readonly status: ProposalStatus
  readonly channelId: string
  readonly surfaceMessageId: string | null
  readonly summary: string
  readonly payload: TPayload
  readonly actionHash: string
  readonly requiredRoles: readonly Role[]
  readonly requesterId: string
  readonly decidedBy: string | null
  readonly decisionNote: string | null
  readonly resultSummary: string | null
  readonly error: string | null
  readonly createdAt: number
  readonly expiresAt: number
  readonly updatedAt: number
}

type ProposalRow = {
  id: string
  kind: string
  status: ProposalStatus
  channel_id: string
  surface_message_id: string | null
  summary: string
  payload_json: string
  action_hash: string
  required_roles_json: string
  requester_id: string
  decided_by: string | null
  decision_note: string | null
  result_summary: string | null
  error: string | null
  created_at: number
  expires_at: number
  updated_at: number
}

function toProposal<T>(row: ProposalRow): ProposalRecord<T> {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    channelId: row.channel_id,
    surfaceMessageId: row.surface_message_id,
    summary: row.summary,
    payload: JSON.parse(row.payload_json) as T,
    actionHash: row.action_hash,
    requiredRoles: JSON.parse(row.required_roles_json) as Role[],
    requesterId: row.requester_id,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
    resultSummary: row.result_summary,
    error: row.error,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  }
}

export type ProposalHandler<TPayload = Record<string, unknown>> = (
  proposal: ProposalRecord<TPayload>,
  approver: PersonRecord
) => Promise<{ readonly summary: string; readonly silent?: boolean }>

const DEFAULT_TTL_MS = 72 * 60 * 60_000

/**
 * Durable compare-and-set proposal machine for human-in-the-loop approvals:
 * - Enforces exact channel match + non-empty verified `requiredRoles`.
 * - Enforces expiry atomically inside the conditional SQLite UPDATE.
 * - `recoverInterrupted()` transitions any `approved` or `applying` rows stranded by a crash to `failed` on startup.
 */
export class ProposalMachine {
  private readonly handlers = new Map<string, ProposalHandler<any>>()

  private constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    now: () => number = Date.now
  ): Promise<ProposalMachine> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_proposals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        surface_message_id TEXT UNIQUE,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        action_hash TEXT NOT NULL,
        required_roles_json TEXT NOT NULL,
        requester_id TEXT NOT NULL,
        decided_by TEXT,
        decision_note TEXT,
        result_summary TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_proposals_status ON engine_proposals(status, expires_at);
      CREATE INDEX IF NOT EXISTS engine_proposals_msg ON engine_proposals(surface_message_id);
    `)
    return new ProposalMachine(db, now)
  }

  registerHandler<TPayload = Record<string, unknown>>(
    kind: string,
    handler: ProposalHandler<TPayload>
  ): void {
    if (this.handlers.has(kind)) {
      throw new Error(
        `Proposal handler for kind '${kind}' is already registered.`
      )
    }
    this.handlers.set(kind, handler)
  }

  async create<TPayload extends Record<string, unknown>>(input: {
    readonly id?: string
    readonly kind: string
    readonly channelId: string
    readonly summary: string
    readonly payload: TPayload
    readonly requiredRoles: readonly Role[]
    readonly requesterId: string
    readonly ttlMs?: number
  }): Promise<ProposalRecord<TPayload>> {
    if (!input.requiredRoles.length) {
      throw new Error(
        `Proposal '${input.kind}' must declare at least one required role.`
      )
    }
    const id = input.id ?? `prop_${randomUUID().slice(0, 12)}`
    const createdAt = this.now()
    const expiresAt = createdAt + (input.ttlMs ?? DEFAULT_TTL_MS)
    const actionHash = computeActionHash(input.payload)
    const row = await this.db.get<ProposalRow>(
      `INSERT INTO engine_proposals (
        id, kind, status, channel_id, surface_message_id, summary, payload_json,
        action_hash, required_roles_json, requester_id, created_at, expires_at, updated_at
      ) VALUES (?, ?, 'proposed', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *`,
      id,
      input.kind,
      input.channelId,
      input.summary,
      JSON.stringify(input.payload),
      actionHash,
      JSON.stringify([...new Set(input.requiredRoles)]),
      input.requesterId,
      createdAt,
      expiresAt,
      createdAt
    )
    if (!row) throw new Error("Failed to create proposal.")
    return toProposal<TPayload>(row)
  }

  async attachSurfaceMessage(
    proposalId: string,
    surfaceMessageId: string
  ): Promise<boolean> {
    const changed = await this.db.runCounted(
      `UPDATE engine_proposals
       SET surface_message_id = ?, updated_at = ?
       WHERE id = ? AND status = 'proposed' AND surface_message_id IS NULL`,
      surfaceMessageId,
      this.now(),
      proposalId
    )
    return changed > 0
  }

  async markPostFailed(
    proposalId: string,
    error: string
  ): Promise<ProposalRecord | undefined> {
    return this.transition(proposalId, "proposed", "failed", { error })
  }

  async getById<T = Record<string, unknown>>(
    id: string
  ): Promise<ProposalRecord<T> | undefined> {
    const row = await this.db.get<ProposalRow>(
      "SELECT * FROM engine_proposals WHERE id = ?",
      id
    )
    return row ? toProposal<T>(row) : undefined
  }

  async findBySurfaceMessage<T = Record<string, unknown>>(
    surfaceMessageId: string,
    expectedChannelId?: string
  ): Promise<ProposalRecord<T> | undefined> {
    const row = expectedChannelId
      ? await this.db.get<ProposalRow>(
          "SELECT * FROM engine_proposals WHERE surface_message_id = ? AND channel_id = ?",
          surfaceMessageId,
          expectedChannelId
        )
      : await this.db.get<ProposalRow>(
          "SELECT * FROM engine_proposals WHERE surface_message_id = ?",
          surfaceMessageId
        )
    return row ? toProposal<T>(row) : undefined
  }

  async listPending(channelId?: string): Promise<ProposalRecord[]> {
    const rows = channelId
      ? await this.db.all<ProposalRow>(
          "SELECT * FROM engine_proposals WHERE status = 'proposed' AND surface_message_id IS NOT NULL AND channel_id = ? ORDER BY created_at DESC",
          channelId
        )
      : await this.db.all<ProposalRow>(
          "SELECT * FROM engine_proposals WHERE status = 'proposed' AND surface_message_id IS NOT NULL ORDER BY created_at DESC"
        )
    return rows.map((r) => toProposal(r))
  }

  /**
   * Startup recovery: any proposal left in `approved` or `applying` after a crash or SIGKILL
   * is transitioned to `failed` so it never stays permanently wedged.
   */
  async recoverInterrupted(): Promise<ProposalRecord[]> {
    const now = this.now()
    const rows = await this.db.all<ProposalRow>(
      `UPDATE engine_proposals
       SET status = 'failed',
           error = COALESCE(error, 'Interrupted by process restart while applying; verify external state before retrying.'),
           updated_at = ?
       WHERE status IN ('approved', 'applying')
       RETURNING *`,
      now
    )
    return rows.map((r) => toProposal(r))
  }

  private async transition(
    id: string,
    from: ProposalStatus,
    to: ProposalStatus,
    fields: {
      decidedBy?: string | null
      decisionNote?: string | null
      resultSummary?: string | null
      error?: string | null
      requireUnexpired?: boolean
    } = {}
  ): Promise<ProposalRecord | undefined> {
    if (!TRANSITIONS[from].includes(to)) {
      throw new Error(`Invalid proposal transition: ${from} -> ${to}`)
    }
    const now = this.now()
    const expiryClause = fields.requireUnexpired ? " AND expires_at > ?" : ""
    const params: (string | number | null)[] = [
      to,
      fields.decidedBy ?? null,
      fields.decisionNote ?? null,
      fields.resultSummary ?? null,
      fields.error ?? null,
      now,
      id,
      from,
    ]
    if (fields.requireUnexpired) params.push(now)

    const row = await this.db.get<ProposalRow>(
      `UPDATE engine_proposals
       SET status = ?,
           decided_by = COALESCE(?, decided_by),
           decision_note = COALESCE(?, decision_note),
           result_summary = COALESCE(?, result_summary),
           error = COALESCE(?, error),
           updated_at = ?
       WHERE id = ? AND status = ?${expiryClause}
       RETURNING *`,
      ...params
    )
    return row ? toProposal(row) : undefined
  }

  async approveAndApply(
    proposalId: string,
    actor: PersonRecord,
    options: {
      readonly note?: string
      readonly expectedChannelId?: string
    } = {}
  ): Promise<
    | {
        readonly outcome: "applied"
        readonly proposal: ProposalRecord
        readonly silent?: boolean
      }
    | { readonly outcome: "unauthorized"; readonly proposal: ProposalRecord }
    | { readonly outcome: "wrong_channel"; readonly proposal: ProposalRecord }
    | { readonly outcome: "not_found" }
    | { readonly outcome: "already_settled"; readonly proposal: ProposalRecord }
    | { readonly outcome: "expired"; readonly proposal: ProposalRecord }
    | {
        readonly outcome: "failed"
        readonly proposal: ProposalRecord
        readonly error: string
      }
  > {
    const existing = await this.getById(proposalId)
    if (!existing) return { outcome: "not_found" }
    if (
      options.expectedChannelId &&
      existing.channelId !== options.expectedChannelId
    ) {
      return { outcome: "wrong_channel", proposal: existing }
    }
    if (existing.status !== "proposed") {
      return { outcome: "already_settled", proposal: existing }
    }
    if (
      !hasAnyRole(actor, existing.requiredRoles, { failClosedOnEmpty: true })
    ) {
      return { outcome: "unauthorized", proposal: existing }
    }
    if (existing.expiresAt <= this.now()) {
      const expired =
        (await this.transition(proposalId, "proposed", "expired")) ??
        (await this.getById(proposalId))!
      return { outcome: "expired", proposal: expired }
    }
    if (computeActionHash(existing.payload) !== existing.actionHash) {
      const failed = (await this.transition(proposalId, "proposed", "failed", {
        error: "Action hash mismatch; payload integrity check failed.",
      }))!
      return { outcome: "failed", proposal: failed, error: failed.error! }
    }

    const approved = await this.transition(proposalId, "proposed", "approved", {
      decidedBy: actor.id,
      decisionNote: options.note ?? null,
      requireUnexpired: true,
    })
    if (!approved) {
      const latest = (await this.getById(proposalId))!
      if (latest.status === "proposed" && latest.expiresAt <= this.now()) {
        const expired =
          (await this.transition(proposalId, "proposed", "expired")) ?? latest
        return { outcome: "expired", proposal: expired }
      }
      return { outcome: "already_settled", proposal: latest }
    }

    const handler = this.handlers.get(approved.kind)
    if (!handler) {
      const failed = (await this.transition(proposalId, "approved", "failed", {
        error: `No handler registered for proposal kind '${approved.kind}'.`,
      }))!
      return { outcome: "failed", proposal: failed, error: failed.error! }
    }

    const applying = await this.transition(proposalId, "approved", "applying")
    if (!applying) {
      return {
        outcome: "already_settled",
        proposal: (await this.getById(proposalId))!,
      }
    }

    try {
      const result = await handler(applying, actor)
      const applied = (await this.transition(
        proposalId,
        "applying",
        "applied",
        {
          resultSummary: result.summary,
        }
      ))!
      return { outcome: "applied", proposal: applied, silent: result.silent }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failed = (await this.transition(proposalId, "applying", "failed", {
        error: message,
      }))!
      return { outcome: "failed", proposal: failed, error: message }
    }
  }

  async cancel(
    proposalId: string,
    actor: PersonRecord,
    options: {
      readonly note?: string
      readonly expectedChannelId?: string
    } = {}
  ): Promise<
    | { readonly outcome: "cancelled"; readonly proposal: ProposalRecord }
    | { readonly outcome: "unauthorized"; readonly proposal: ProposalRecord }
    | { readonly outcome: "wrong_channel"; readonly proposal: ProposalRecord }
    | { readonly outcome: "not_found" }
    | { readonly outcome: "expired"; readonly proposal: ProposalRecord }
    | { readonly outcome: "already_settled"; readonly proposal: ProposalRecord }
  > {
    const existing = await this.getById(proposalId)
    if (!existing) return { outcome: "not_found" }
    if (
      options.expectedChannelId &&
      existing.channelId !== options.expectedChannelId
    ) {
      return { outcome: "wrong_channel", proposal: existing }
    }
    if (existing.status !== "proposed") {
      return { outcome: "already_settled", proposal: existing }
    }
    if (
      !hasAnyRole(actor, existing.requiredRoles, { failClosedOnEmpty: true })
    ) {
      return { outcome: "unauthorized", proposal: existing }
    }
    if (existing.expiresAt <= this.now()) {
      const expired =
        (await this.transition(proposalId, "proposed", "expired")) ??
        (await this.getById(proposalId))!
      return { outcome: "expired", proposal: expired }
    }
    const cancelled = await this.transition(
      proposalId,
      "proposed",
      "cancelled",
      {
        decidedBy: actor.id,
        decisionNote: options.note ?? null,
        requireUnexpired: true,
      }
    )
    if (!cancelled) {
      return {
        outcome: "already_settled",
        proposal: (await this.getById(proposalId))!,
      }
    }
    return { outcome: "cancelled", proposal: cancelled }
  }

  async sweepExpired(): Promise<ProposalRecord[]> {
    const now = this.now()
    const rows = await this.db.all<ProposalRow>(
      `UPDATE engine_proposals
       SET status = 'expired', updated_at = ?
       WHERE status = 'proposed' AND expires_at <= ?
       RETURNING *`,
      now,
      now
    )
    return rows.map((r) => toProposal(r))
  }
}
