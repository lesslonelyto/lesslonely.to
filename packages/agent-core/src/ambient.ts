import type { SqliteDatabase } from "@earendil-works/chord/sqlite"
import type { InboundEvent, ModelRunner } from "./types.ts"

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

export type AmbientBudgets = {
  readonly messagePerChannelHour: number
  readonly messagePerChannelDay: number
  readonly messagePerPersonDay: number
  readonly reactionPerChannelHour: number
  readonly reactionPerChannelDay: number
  readonly triagePerChannelHour: number
  readonly triagePerDay: number
}

export const DEFAULT_AMBIENT_BUDGETS: AmbientBudgets = {
  messagePerChannelHour: 3,
  messagePerChannelDay: 12,
  messagePerPersonDay: 4,
  reactionPerChannelHour: 6,
  reactionPerChannelDay: 24,
  triagePerChannelHour: 12,
  triagePerDay: 80,
}

export type AmbientDecision =
  | { readonly action: "ignore"; readonly reason: string }
  | {
      readonly action: "react"
      readonly emoji: string
      readonly reason: string
    }
  | { readonly action: "reply"; readonly reason: string }

const THANKS_PATTERN =
  /^(?:thanks?(?:\s+(?:so\s+much|a\s+lot|a\s+ton|everyone|all|bot))?|thx|ty|tysm|appreciate\s+it|cheers|awesome,?\s+thanks?)[!.🙏❤️]*$/i

const SERIOUS_PATTERNS: readonly RegExp[] = [
  /\b(?:passed\s+away|funeral|bereavement|grief|suicid(?:e|al)|self[- ]harm|harass(?:ment|ed)|assault|emergency|hospitalized)\b/i,
  /\b(?:code\s+of\s+conduct\s+violation|banned\s+from|kick(?:ed)?\s+out\s+for|unsafe\s+with)\b/i,
]

const QUESTION_OR_HELP_HINT =
  /\?|\b(?:when|where|how\s+do|anyone\s+know|link\s+to|rsvp|calendar|schedule|meetup|event|apply|join|sign\s+up|register)\b/i

export function isThanks(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 80) return false
  return THANKS_PATTERN.test(trimmed)
}

export function readRoom(texts: readonly string[]): {
  readonly serious: boolean
  readonly reason?: string
} {
  for (const text of texts) {
    for (const pattern of SERIOUS_PATTERNS) {
      if (pattern.test(text)) {
        return { serious: true, reason: "sensitive_or_serious_conversation" }
      }
    }
  }
  return { serious: false }
}

/**
 * Detects bare "Maya, can you..." or "@Maya ..." directed at another human participant
 * so the bot does not butt into two people talking to each other.
 */
export function addressesOtherByName(
  raw: string,
  knownNames: ReadonlySet<string>,
  botNames: ReadonlySet<string> = new Set(["bot"])
): boolean {
  const trimmed = raw.trim()
  const match =
    /^@?(\p{L}[\p{L}-]{1,20})(?:[:,]|\s+(?:can|could|do|did|are|will|would|hey|pls|please)\b)/u.exec(
      trimmed
    )
  if (!match) return false
  const candidate = match[1]!.normalize("NFC").toLowerCase()
  if (botNames.has(candidate)) return false
  return knownNames.has(candidate)
}

/**
 * Courage-style anti-nosy ambient layer:
 * 1. Free deterministic rules first (`readRoom`, hush, `addressesOtherByName`, `isThanks`).
 * 2. Hard code-enforced hourly/daily budgets persisted in SQLite.
 * 3. Optional cheap classifier only when free rules + budgets pass.
 */
export class AmbientGate {
  private constructor(
    private readonly db: SqliteDatabase,
    private readonly budgets: AmbientBudgets,
    private readonly now: () => number,
    private readonly minConfidence: number
  ) {}

  static async open(
    db: SqliteDatabase,
    options: {
      readonly budgets?: Partial<AmbientBudgets>
      readonly now?: () => number
      readonly minConfidence?: number
    } = {}
  ): Promise<AmbientGate> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_ambient_events (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('message', 'reaction', 'triage')),
        channel_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_ambient_channel ON engine_ambient_events(kind, channel_id, at);
      CREATE INDEX IF NOT EXISTS engine_ambient_person ON engine_ambient_events(kind, person_id, at);

      CREATE TABLE IF NOT EXISTS engine_ambient_hush (
        channel_id TEXT PRIMARY KEY,
        until_at INTEGER NOT NULL,
        reason TEXT NOT NULL
      ) STRICT;
    `)
    return new AmbientGate(
      db,
      { ...DEFAULT_AMBIENT_BUDGETS, ...options.budgets },
      options.now ?? Date.now,
      options.minConfidence ?? 0.72
    )
  }

  async hushChannel(
    channelId: string,
    durationMs: number,
    reason: string
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO engine_ambient_hush (channel_id, until_at, reason)
       VALUES (?, ?, ?)
       ON CONFLICT (channel_id) DO UPDATE SET until_at = excluded.until_at, reason = excluded.reason`,
      channelId,
      this.now() + durationMs,
      reason
    )
  }

  async isHushed(channelId: string): Promise<boolean> {
    const row = await this.db.get<{ until_at: number }>(
      "SELECT until_at FROM engine_ambient_hush WHERE channel_id = ?",
      channelId
    )
    return row !== undefined && row.until_at > this.now()
  }

  async record(
    kind: "message" | "reaction" | "triage",
    channelId: string,
    personId: string
  ): Promise<void> {
    await this.db.run(
      "INSERT INTO engine_ambient_events (kind, channel_id, person_id, at) VALUES (?, ?, ?, ?)",
      kind,
      channelId,
      personId,
      this.now()
    )
  }

  private async countSince(
    kind: "message" | "reaction" | "triage",
    since: number,
    filter: { channelId?: string; personId?: string }
  ): Promise<number> {
    if (filter.channelId) {
      const row = await this.db.get<{ c: number }>(
        "SELECT COUNT(*) AS c FROM engine_ambient_events WHERE kind = ? AND channel_id = ? AND at >= ?",
        kind,
        filter.channelId,
        since
      )
      return row?.c ?? 0
    }
    if (filter.personId) {
      const row = await this.db.get<{ c: number }>(
        "SELECT COUNT(*) AS c FROM engine_ambient_events WHERE kind = ? AND person_id = ? AND at >= ?",
        kind,
        filter.personId,
        since
      )
      return row?.c ?? 0
    }
    const row = await this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM engine_ambient_events WHERE kind = ? AND at >= ?",
      kind,
      since
    )
    return row?.c ?? 0
  }

  async evaluate(input: {
    readonly event: InboundEvent
    readonly personId: string
    readonly channelName: string
    readonly knownParticipantNames: ReadonlySet<string>
    readonly botNames?: ReadonlySet<string>
    readonly modelRunner?: ModelRunner
  }): Promise<AmbientDecision> {
    const {
      event,
      personId,
      channelName,
      knownParticipantNames,
      botNames,
      modelRunner,
    } = input
    const now = this.now()

    if (await this.isHushed(event.channelId)) {
      return { action: "ignore", reason: "channel_hushed" }
    }

    const recentTexts = [
      ...(event.recentMessages ?? []).map((m) => m.text),
      event.text,
    ]
    const room = readRoom(recentTexts)
    if (room.serious) {
      return { action: "ignore", reason: room.reason ?? "serious_room" }
    }

    // Light thanks after a recent bot reply -> small reaction, no LLM call.
    const recentBotSpoke = (event.recentMessages ?? [])
      .slice(-3)
      .some((m) => m.isBot)
    if (recentBotSpoke && isThanks(event.text)) {
      const chHour = await this.countSince("reaction", now - HOUR_MS, {
        channelId: event.channelId,
      })
      const chDay = await this.countSince("reaction", now - DAY_MS, {
        channelId: event.channelId,
      })
      if (
        chHour < this.budgets.reactionPerChannelHour &&
        chDay < this.budgets.reactionPerChannelDay
      ) {
        await this.record("reaction", event.channelId, personId)
        return { action: "react", emoji: "🙌", reason: "thanks_ack" }
      }
      return { action: "ignore", reason: "reaction_budget_exhausted" }
    }

    if (addressesOtherByName(event.text, knownParticipantNames, botNames)) {
      return { action: "ignore", reason: "addressed_to_another_person" }
    }

    // Check message budgets before spending any triage tokens.
    const [msgChHour, msgChDay, msgPersonDay] = await Promise.all([
      this.countSince("message", now - HOUR_MS, { channelId: event.channelId }),
      this.countSince("message", now - DAY_MS, { channelId: event.channelId }),
      this.countSince("message", now - DAY_MS, { personId }),
    ])
    if (
      msgChHour >= this.budgets.messagePerChannelHour ||
      msgChDay >= this.budgets.messagePerChannelDay ||
      msgPersonDay >= this.budgets.messagePerPersonDay
    ) {
      return { action: "ignore", reason: "message_budget_exhausted" }
    }

    if (!QUESTION_OR_HELP_HINT.test(event.text)) {
      return { action: "ignore", reason: "no_help_signal" }
    }

    // If a cheap classifier is configured, check triage budgets and ask it.
    if (modelRunner?.classifyAmbient) {
      const [trChHour, trDay] = await Promise.all([
        this.countSince("triage", now - HOUR_MS, {
          channelId: event.channelId,
        }),
        this.countSince("triage", now - DAY_MS, {}),
      ])
      if (
        trChHour >= this.budgets.triagePerChannelHour ||
        trDay >= this.budgets.triagePerDay
      ) {
        return { action: "ignore", reason: "triage_budget_exhausted" }
      }
      await this.record("triage", event.channelId, personId)
      const verdict = await modelRunner.classifyAmbient({
        channelName,
        recentMessages: (event.recentMessages ?? [])
          .slice(-6)
          .map((m) => `${m.senderName}: ${m.text}`),
        candidateMessage: event.text,
      })
      if (!verdict.shouldReply || verdict.confidence < this.minConfidence) {
        return { action: "ignore", reason: `triage_declined:${verdict.reason}` }
      }
    }

    await this.record("message", event.channelId, personId)
    return { action: "reply", reason: "proactive_helpful" }
  }
}
