import type { SqliteDatabase } from "@earendil-works/chord/sqlite"

export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat"

const WEEKDAYS: readonly Weekday[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
]
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export type FeedSchedule = {
  readonly timezone: string
  readonly days: readonly Weekday[]
  readonly slots: readonly { readonly name: string; readonly time: string }[]
}

export type ScheduleSlot = {
  readonly id: string
  readonly name: string
  readonly at: number
  readonly weekday: Weekday
}

export type ScheduledJob = {
  readonly id: string
  readonly schedule: FeedSchedule
  run(slot: ScheduleSlot): Promise<void>
}

function getLocal(timezone: string, at: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value])
  )
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

/** DST-aware local wall-clock to UTC epoch conversion. */
export function getZonedInstant(
  timezone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const offset = (at: number) => {
    const local = getLocal(timezone, at)
    return (
      Date.UTC(
        local.year,
        local.month - 1,
        local.day,
        local.hour,
        local.minute,
        local.second
      ) - at
    )
  }
  const guess = wall - offset(wall)
  return wall - offset(guess)
}

export function listSlots(
  schedule: FeedSchedule,
  now: number,
  daysBack = 7
): ScheduleSlot[] {
  for (const slot of schedule.slots) {
    if (!TIME_RE.test(slot.time))
      throw new Error(`Invalid HH:MM schedule time '${slot.time}'.`)
  }
  const today = getLocal(schedule.timezone, now)
  const slots: ScheduleSlot[] = []
  for (let back = daysBack; back >= 0; back -= 1) {
    const date = new Date(
      Date.UTC(today.year, today.month - 1, today.day - back)
    )
    const weekday = WEEKDAYS[date.getUTCDay()]!
    if (!schedule.days.includes(weekday)) continue
    const dayStr = date.toISOString().slice(0, 10)
    for (const slot of schedule.slots) {
      const [hour, minute] = slot.time.split(":").map(Number) as [
        number,
        number,
      ]
      slots.push({
        id: `${dayStr} ${slot.name}`,
        name: slot.name,
        weekday,
        at: getZonedInstant(
          schedule.timezone,
          date.getUTCFullYear(),
          date.getUTCMonth() + 1,
          date.getUTCDate(),
          hour,
          minute
        ),
      })
    }
  }
  return slots.sort((a, b) => a.at - b.at)
}

export function getDueSlot(
  schedule: FeedSchedule,
  now: number
): ScheduleSlot | undefined {
  return listSlots(schedule, now)
    .filter((s) => s.at <= now)
    .at(-1)
}

/**
 * Courage-style durable named-slot scheduler:
 * stores `last_slot_id` in SQLite so restarts never double-post a digest or silently skip one.
 */
export class DurableScheduler {
  private readonly jobs = new Map<string, ScheduledJob>()

  private constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    now: () => number = Date.now
  ): Promise<DurableScheduler> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_schedule_cursors (
        job_id TEXT PRIMARY KEY,
        last_slot_id TEXT NOT NULL,
        last_slot_at INTEGER NOT NULL,
        ran_at INTEGER NOT NULL
      ) STRICT;
    `)
    return new DurableScheduler(db, now)
  }

  register(job: ScheduledJob): void {
    this.jobs.set(job.id, job)
  }

  async tick(): Promise<{ readonly ran: string[]; readonly errors: string[] }> {
    const now = this.now()
    const ran: string[] = []
    const errors: string[] = []

    for (const job of this.jobs.values()) {
      const due = getDueSlot(job.schedule, now)
      if (!due) continue
      const cursor = await this.db.get<{
        last_slot_id: string
        last_slot_at: number
      }>(
        "SELECT last_slot_id, last_slot_at FROM engine_schedule_cursors WHERE job_id = ?",
        job.id
      )
      if (
        cursor &&
        (cursor.last_slot_id === due.id || cursor.last_slot_at >= due.at)
      ) {
        continue
      }
      try {
        await job.run(due)
        await this.db.run(
          `INSERT INTO engine_schedule_cursors (job_id, last_slot_id, last_slot_at, ran_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (job_id) DO UPDATE SET
             last_slot_id = excluded.last_slot_id,
             last_slot_at = excluded.last_slot_at,
             ran_at = excluded.ran_at`,
          job.id,
          due.id,
          due.at,
          now
        )
        ran.push(`${job.id}:${due.id}`)
      } catch (error) {
        errors.push(
          `${job.id}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    return { ran, errors }
  }
}
