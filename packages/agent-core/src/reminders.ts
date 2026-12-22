import { containsCredential, redactSecrets } from "./redaction.ts"
import type { SqliteDatabase } from "@earendil-works/chord/sqlite"

export type ReminderRepeat = "none" | "daily" | "weekly"
export type ReminderStatus =
  "pending" | "firing" | "sent" | "cancelled" | "failed"

export type ReminderRecord = {
  readonly id: number
  readonly channelId: string
  readonly requesterId: string
  readonly requesterName: string
  readonly message: string
  readonly dueAt: number
  readonly repeat: ReminderRepeat
  readonly timezone: string
  readonly status: ReminderStatus
  readonly failureCount: number
  readonly createdAt: number
  readonly firedAt: number | null
}

type ReminderRow = {
  id: number
  channel_id: string
  requester_id: string
  requester_name: string
  message: string
  due_at: number
  repeat: ReminderRepeat
  timezone: string
  status: ReminderStatus
  failure_count: number
  created_at: number
  fired_at: number | null
}

const MAX_MESSAGE_CHARS = 400
const MAX_ACTIVE_PER_CHANNEL = 50
const MAX_FAILURES = 3
const RETRY_BACKOFF_MS = 2 * 60_000

function mapRow(row: ReminderRow): ReminderRecord {
  return {
    id: row.id,
    channelId: row.channel_id,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    message: row.message,
    dueAt: row.due_at,
    repeat: row.repeat,
    timezone: row.timezone,
    status: row.status,
    failureCount: row.failure_count,
    createdAt: row.created_at,
    firedAt: row.fired_at,
  }
}

/**
 * Advances a timestamp by `days` local wall-clock days in `timezone` (DST-safe).
 */
export function advanceLocalDays(
  timestampMs: number,
  days: number,
  timezone: string
): number {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
  const readParts = (ms: number) => {
    const out: Record<string, number> = {}
    for (const p of fmt.formatToParts(new Date(ms))) {
      if (p.type !== "literal") out[p.type] = Number(p.value)
    }
    return {
      year: out.year ?? 1970,
      month: out.month ?? 1,
      day: out.day ?? 1,
      hour: out.hour ?? 0,
      minute: out.minute ?? 0,
      second: out.second ?? 0,
    }
  }
  const orig = readParts(timestampMs)
  const targetWallUtc = Date.UTC(
    orig.year,
    orig.month - 1,
    orig.day + days,
    orig.hour,
    orig.minute,
    orig.second
  )
  let guess = timestampMs + days * 24 * 60 * 60_000
  for (let i = 0; i < 3; i += 1) {
    const got = readParts(guess)
    const gotWallUtc = Date.UTC(
      got.year,
      got.month - 1,
      got.day,
      got.hour,
      got.minute,
      got.second
    )
    const delta = targetWallUtc - gotWallUtc
    if (delta === 0) break
    guess += delta
  }
  return guess
}

/**
 * Durable SQLite reminder store for user-requested one-off and recurring reminders.
 * - Channel-scoped: a reminder only fires in the allowlisted channel where it was created.
 * - Single-flight + atomic SQLite claim (`pending` -> `firing`) prevents double-firing.
 * - Rejects raw credentials and redacts known secrets before persisting.
 */
export class ReminderStore {
  private inFlight: Promise<{
    readonly fired: number[]
    readonly errors: string[]
  }> | null = null

  private constructor(
    private readonly db: SqliteDatabase,
    private readonly knownSecrets: readonly string[],
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    options: {
      readonly knownSecrets?: readonly string[]
      readonly now?: () => number
    } = {}
  ): Promise<ReminderStore> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_reminders (
        id INTEGER PRIMARY KEY,
        channel_id TEXT NOT NULL,
        requester_id TEXT NOT NULL,
        requester_name TEXT NOT NULL,
        message TEXT NOT NULL,
        due_at INTEGER NOT NULL,
        repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekly')),
        timezone TEXT NOT NULL DEFAULT 'UTC',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'firing', 'sent', 'cancelled', 'failed')),
        failure_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        fired_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_reminders_due ON engine_reminders(status, due_at);
      CREATE INDEX IF NOT EXISTS engine_reminders_channel ON engine_reminders(channel_id, status);
    `)
    return new ReminderStore(
      db,
      options.knownSecrets ?? [],
      options.now ?? Date.now
    )
  }

  /** Recovers any reminders left in `firing` across a process restart so they are not stuck forever. */
  async recoverInterrupted(): Promise<number> {
    return this.db.runCounted(
      "UPDATE engine_reminders SET status = 'pending' WHERE status = 'firing'"
    )
  }

  async create(input: {
    readonly channelId: string
    readonly requesterId: string
    readonly requesterName: string
    readonly message: string
    readonly dueAt: number
    readonly repeat?: ReminderRepeat
    readonly timezone?: string
  }): Promise<ReminderRecord> {
    const rawNormalized = input.message.replace(/\s+/g, " ").trim()
    if (!rawNormalized) throw new Error("Reminder message cannot be empty.")
    if (containsCredential(rawNormalized)) {
      throw new Error(
        "Refusing to store a reminder containing a raw secret or credential."
      )
    }
    const cleaned = redactSecrets(rawNormalized, this.knownSecrets)
    if (cleaned.length > MAX_MESSAGE_CHARS) {
      throw new Error(
        `Reminder message exceeds ${MAX_MESSAGE_CHARS} characters.`
      )
    }
    if (!Number.isFinite(input.dueAt)) {
      throw new Error("Reminder dueAt must be a valid timestamp.")
    }
    const now = this.now()
    if (input.dueAt < now - 60_000) {
      throw new Error(
        "Reminder time is in the past. Please specify a future time."
      )
    }
    const repeat: ReminderRepeat = input.repeat ?? "none"
    if (repeat !== "none" && repeat !== "daily" && repeat !== "weekly") {
      throw new Error(
        `Invalid repeat '${repeat}'. Expected 'none', 'daily', or 'weekly'.`
      )
    }
    const timezone = input.timezone?.trim() || "UTC"
    // Validate timezone early
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(
      new Date(now)
    )

    const active = await this.db.get<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM engine_reminders WHERE channel_id = ? AND status IN ('pending', 'firing')",
      input.channelId
    )
    if ((active?.cnt ?? 0) >= MAX_ACTIVE_PER_CHANNEL) {
      throw new Error(
        `This channel already has ${MAX_ACTIVE_PER_CHANNEL} active reminders. Cancel one first.`
      )
    }

    await this.db.run(
      `INSERT INTO engine_reminders (channel_id, requester_id, requester_name, message, due_at, repeat, timezone, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      input.channelId,
      input.requesterId,
      input.requesterName,
      cleaned,
      Math.round(input.dueAt),
      repeat,
      timezone,
      now
    )
    const row = await this.db.get<ReminderRow>(
      "SELECT * FROM engine_reminders ORDER BY id DESC LIMIT 1"
    )
    return mapRow(row!)
  }

  async listPending(channelId: string): Promise<ReminderRecord[]> {
    const rows = await this.db.all<ReminderRow>(
      "SELECT * FROM engine_reminders WHERE channel_id = ? AND status IN ('pending', 'firing') ORDER BY due_at ASC, id ASC",
      channelId
    )
    return rows.map(mapRow)
  }

  async cancel(id: number, channelId: string): Promise<boolean> {
    const count = await this.db.runCounted(
      "UPDATE engine_reminders SET status = 'cancelled' WHERE id = ? AND channel_id = ? AND status IN ('pending', 'firing')",
      id,
      channelId
    )
    return count > 0
  }

  tick(
    onFire: (reminder: ReminderRecord) => Promise<void>
  ): Promise<{ readonly fired: number[]; readonly errors: string[] }> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.runTick(onFire).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async runTick(
    onFire: (reminder: ReminderRecord) => Promise<void>
  ): Promise<{ readonly fired: number[]; readonly errors: string[] }> {
    const now = this.now()
    const due = await this.db.all<ReminderRow>(
      "SELECT * FROM engine_reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC, id ASC LIMIT 10",
      now
    )
    const fired: number[] = []
    const errors: string[] = []

    for (const row of due) {
      const claimed = await this.db.runCounted(
        "UPDATE engine_reminders SET status = 'firing' WHERE id = ? AND status = 'pending'",
        row.id
      )
      if (claimed === 0) continue

      const record = mapRow(row)
      try {
        await onFire(record)
        const sentAt = this.now()
        if (record.repeat === "daily" || record.repeat === "weekly") {
          const stepDays = record.repeat === "daily" ? 1 : 7
          let nextDue = advanceLocalDays(
            record.dueAt,
            stepDays,
            record.timezone
          )
          while (nextDue <= sentAt) {
            nextDue = advanceLocalDays(nextDue, stepDays, record.timezone)
          }
          await this.db.run(
            "UPDATE engine_reminders SET status = 'pending', due_at = ?, fired_at = ?, failure_count = 0, last_error = NULL WHERE id = ?",
            nextDue,
            sentAt,
            record.id
          )
        } else {
          await this.db.run(
            "UPDATE engine_reminders SET status = 'sent', fired_at = ?, last_error = NULL WHERE id = ?",
            sentAt,
            record.id
          )
        }
        fired.push(record.id)
      } catch (error) {
        const msg = redactSecrets(
          error instanceof Error ? error.message : String(error),
          this.knownSecrets
        )
        const nextFailures = record.failureCount + 1
        if (nextFailures >= MAX_FAILURES) {
          await this.db.run(
            "UPDATE engine_reminders SET status = 'failed', failure_count = ?, last_error = ? WHERE id = ?",
            nextFailures,
            msg,
            record.id
          )
        } else {
          await this.db.run(
            "UPDATE engine_reminders SET status = 'pending', due_at = ?, failure_count = ?, last_error = ? WHERE id = ?",
            this.now() + RETRY_BACKOFF_MS,
            nextFailures,
            msg,
            record.id
          )
        }
        errors.push(`reminder#${record.id}: ${msg}`)
      }
    }

    return { fired, errors }
  }
}
