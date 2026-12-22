import type { SqliteDatabase } from "@agent-engine/core"
import { isGroupJid, normalizeWhatsAppJid } from "./types.ts"

export type OutboundGuardOptions = {
  /** Minimum delay before sending a message (ms). Set to 0 in tests. */
  readonly minJitterMs?: number
  /** Maximum delay before sending a message (ms). Set to 0 in tests. */
  readonly maxJitterMs?: number
  /** Maximum outbound sends allowed per rolling 60-second window. */
  readonly maxSendsPerMinute?: number
  /** Explicit allow-list of group JIDs. Empty set DENIES all groups (fail closed). */
  readonly allowedGroupJids?: readonly string[]
  /** Disable all 1:1 DMs by default (recommended for community bots). */
  readonly allowDirectMessages?: boolean
  /** Optional SQLite database to persist circuit-breaker state across restarts. */
  readonly database?: SqliteDatabase
  /** Called immediately when a ban/restriction error trips the circuit breaker. */
  readonly onCircuitOpen?: (reason: string) => void | Promise<void>
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

const CIRCUIT_BREAKER_CODES = new Set([403, 463, 475])

export class ColdDmBlockedError extends Error {
  constructor(readonly chatJid: string) {
    super(
      `Blocked DM to ${chatJid}: DMs are disabled or no prior inbound conversation exists.`
    )
    this.name = "ColdDmBlockedError"
  }
}

export class CircuitOpenError extends Error {
  constructor(readonly reason: string) {
    super(`WhatsApp outbound queue is paused by circuit breaker: ${reason}`)
    this.name = "CircuitOpenError"
  }
}

/**
 * Anti-ban outbound safety layer:
 * 1. Fail-closed group allow-list (empty = deny all) and `allowDirectMessages: false` default.
 * 2. Human-paced serial queue with random jitter + sliding-window per-minute cap.
 * 3. Persistent circuit breaker: re-checked immediately before send AND persisted to SQLite so
 *    a process restart cannot silently clear a ban/restriction pause.
 */
export class SafeOutboundQueue {
  private readonly minJitterMs: number
  private readonly maxJitterMs: number
  private readonly maxSendsPerMinute: number
  private readonly allowDirectMessages: boolean
  private readonly allowedGroups: Set<string>
  private readonly inboundDmContacts = new Set<string>()
  private readonly sendTimestamps: number[] = []
  private readonly database?: SqliteDatabase
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly onCircuitOpen?: (reason: string) => void | Promise<void>

  private tail: Promise<unknown> = Promise.resolve()
  private pausedReason: string | null = null

  constructor(options: OutboundGuardOptions = {}) {
    this.minJitterMs = options.minJitterMs ?? 2_000
    this.maxJitterMs = options.maxJitterMs ?? 4_500
    this.maxSendsPerMinute = options.maxSendsPerMinute ?? 15
    this.allowDirectMessages = options.allowDirectMessages === true
    this.allowedGroups = new Set(
      (options.allowedGroupJids ?? []).map(normalizeWhatsAppJid)
    )
    this.database = options.database
    this.onCircuitOpen = options.onCircuitOpen
    this.now = options.now ?? Date.now
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  /** Restores any persisted circuit-breaker pause state from SQLite on startup. */
  async initPersistence(database?: SqliteDatabase): Promise<void> {
    const db = database ?? this.database
    if (!db) return
    await db.exec(`
      CREATE TABLE IF NOT EXISTS whatsapp_circuit_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        paused_reason TEXT,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `)
    const row = await db.get<{ paused_reason: string | null }>(
      "SELECT paused_reason FROM whatsapp_circuit_state WHERE id = 1"
    )
    if (row?.paused_reason) {
      this.pausedReason = row.paused_reason
    }
  }

  private persistPause(reason: string | null): void {
    if (!this.database) return
    void this.database
      .run(
        `INSERT INTO whatsapp_circuit_state (id, paused_reason, updated_at)
         VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET paused_reason = excluded.paused_reason, updated_at = excluded.updated_at`,
        reason,
        this.now()
      )
      .catch(() => {})
  }

  allowGroup(chatJid: string): void {
    this.allowedGroups.add(normalizeWhatsAppJid(chatJid))
  }

  recordInboundDmContact(chatJid: string): void {
    if (!this.allowDirectMessages) return
    const norm = normalizeWhatsAppJid(chatJid)
    if (!isGroupJid(norm)) {
      this.inboundDmContacts.add(norm)
    }
  }

  isPaused(): boolean {
    return this.pausedReason !== null
  }

  getPauseReason(): string | null {
    return this.pausedReason
  }

  resume(): void {
    this.pausedReason = null
    this.persistPause(null)
  }

  tripCircuit(reason: string): void {
    if (this.pausedReason !== null) return
    this.pausedReason = reason
    this.persistPause(reason)
    void this.onCircuitOpen?.(reason)
  }

  classifyError(code: number | undefined, message: string): void {
    if (code !== undefined && CIRCUIT_BREAKER_CODES.has(code)) {
      this.tripCircuit(`whatsapp_status_${code}: ${message}`)
      return
    }
    if (
      /\b(?:463|475|403|waha_session_failed|waha_session_stopped|logged[_\s-]?out|banned|temporarily\s+restricted|reachout)\b/i.test(
        message
      )
    ) {
      this.tripCircuit(`whatsapp_policy_error: ${message}`)
    }
  }

  assertTargetAllowed(rawChatJid: string): void {
    const chatJid = normalizeWhatsAppJid(rawChatJid)
    if (this.pausedReason !== null) {
      throw new CircuitOpenError(this.pausedReason)
    }
    if (isGroupJid(chatJid)) {
      if (!this.allowedGroups.has(chatJid)) {
        throw new Error(
          `Outbound blocked: group ${chatJid} is not in allowedGroupJids.`
        )
      }
      return
    }
    if (!this.allowDirectMessages || !this.inboundDmContacts.has(chatJid)) {
      throw new ColdDmBlockedError(chatJid)
    }
  }

  enqueue<T>(
    chatJid: string,
    task: () => Promise<T>,
    options: {
      readonly beforeSend?: () => Promise<void>
      readonly skipJitter?: boolean
    } = {}
  ): Promise<T> {
    this.assertTargetAllowed(chatJid)
    const run = async (): Promise<T> => {
      this.assertTargetAllowed(chatJid)
      await this.enforceRateLimit()
      if (options.beforeSend) {
        await options.beforeSend().catch(() => {})
      }
      if (!options.skipJitter && this.maxJitterMs > 0) {
        const delay =
          this.minJitterMs +
          Math.random() * Math.max(0, this.maxJitterMs - this.minJitterMs)
        if (delay > 0) await this.sleep(Math.round(delay))
      }
      // Re-check circuit breaker immediately before the network call in case it tripped during jitter!
      this.assertTargetAllowed(chatJid)
      this.sendTimestamps.push(this.now())
      try {
        return await task()
      } catch (error) {
        const statusCode =
          typeof error === "object" && error !== null && "statusCode" in error
            ? Number((error as { statusCode?: unknown }).statusCode)
            : undefined
        const msg = error instanceof Error ? error.message : String(error)
        this.classifyError(
          Number.isFinite(statusCode) ? statusCode : undefined,
          msg
        )
        throw error
      }
    }

    const next = this.tail.then(run, run)
    this.tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async enforceRateLimit(): Promise<void> {
    const cutoff = this.now() - 60_000
    while (this.sendTimestamps.length > 0 && this.sendTimestamps[0]! < cutoff) {
      this.sendTimestamps.shift()
    }
    if (this.sendTimestamps.length >= this.maxSendsPerMinute) {
      const waitMs = Math.max(
        250,
        this.sendTimestamps[0]! + 60_000 - this.now()
      )
      await this.sleep(waitMs)
    }
  }
}
