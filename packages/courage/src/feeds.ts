import type { AgentEngine, SurfaceAdapter } from "@agent-engine/core"
import { TORONTO_TIMEZONE } from "./contract.ts"
import type {
  LessLonelyNotionClient,
  NotionEventSummary,
  NotionHostSummary,
} from "./notion-client.ts"
import {
  formatTorontoTime,
  startOfTorontoDay,
  type LessLonelyPostgresClient,
} from "./postgres-client.ts"

export type LessLonelyFeedsOptions = {
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  readonly opsChannelId: string
  readonly eventsChannelId?: string
  readonly postgres?: LessLonelyPostgresClient
  readonly notion?: LessLonelyNotionClient
  readonly vibeCheckNotion?: LessLonelyNotionClient
  /** Replaces the plain count of pending vibe checks. */
  readonly signUpsSection?: () => Promise<string>
}

type DigestEvent = {
  readonly name: string
  readonly startsAt: string | null
  readonly placeName: string | null
  readonly url: string | null
  readonly priceMin: number | null
  readonly priceMax: number | null
  readonly hosts: readonly string[]
  readonly hasPlace: boolean
  readonly hasCoverImage: boolean
}

function parseStart(startsAt: string | null): Date | null {
  if (!startsAt) return null
  return /^\d{4}-\d{2}-\d{2}$/.test(startsAt)
    ? startOfTorontoDay(new Date(`${startsAt}T17:00:00Z`))
    : new Date(startsAt)
}

function getTorontoWeekendWindow(now: Date): { start: Date; end: Date } {
  const today = startOfTorontoDay(now)
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: TORONTO_TIMEZONE,
    weekday: "short",
  }).format(now)
  const offsetToSat: Record<string, number> = {
    Mon: 5,
    Tue: 4,
    Wed: 3,
    Thu: 2,
    Fri: 1,
    Sat: 0,
    Sun: -1,
  }
  const satStart = startOfTorontoDay(
    new Date(
      today.getTime() +
        (offsetToSat[weekday] ?? 0) * 24 * 3600_000 +
        4 * 3600_000
    )
  )
  const friEvening = new Date(satStart.getTime() - 7 * 3600_000)
  const monStart = startOfTorontoDay(
    new Date(satStart.getTime() + 2 * 24 * 3600_000 + 4 * 3600_000)
  )
  return { start: weekday === "Fri" ? friEvening : satStart, end: monStart }
}

function formatPriceLabel(
  priceMin: number | null,
  priceMax: number | null
): string {
  if ((priceMin ?? 0) === 0 && (priceMax ?? 0) === 0) return "Free"
  return `$${priceMin ?? 0}${priceMax && priceMax !== priceMin ? `–$${priceMax}` : ""} CAD`
}

function formatTorontoTimeOnly(startsAt: string | null): string {
  if (!startsAt) return "Time TBA"
  if (/^\d{4}-\d{2}-\d{2}$/.test(startsAt.trim())) return "All day"
  const date = new Date(startsAt)
  if (Number.isNaN(date.getTime())) return formatTorontoTime(startsAt)
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TORONTO_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
  }).format(date)
}

async function loadUpcomingDigestEvents(
  postgres: LessLonelyPostgresClient | undefined,
  notion: LessLonelyNotionClient | undefined,
  now: Date
): Promise<DigestEvent[]> {
  if (notion) {
    const [events, hosts] = await Promise.all([
      notion.listEvents(),
      notion.listHosts().catch(() => [] as NotionHostSummary[]),
    ])
    const hostById = new Map(hosts.map((h) => [h.notionId, h.name]))
    const dayStart = startOfTorontoDay(now)
    return events
      .filter((e: NotionEventSummary) => {
        const s = parseStart(e.startsAt)
        return !s || s >= dayStart
      })
      .map((e) => ({
        name: e.name,
        startsAt: e.startsAt,
        placeName: e.placeName,
        url: e.url,
        priceMin: e.priceMin,
        priceMax: e.priceMax,
        hosts: e.hostIds
          .map((id) => hostById.get(id))
          .filter((n): n is string => Boolean(n)),
        hasPlace: e.hasPlace,
        hasCoverImage: e.hasCoverImage,
      }))
      .sort((a, b) =>
        (a.startsAt ?? "9999").localeCompare(b.startsAt ?? "9999")
      )
  }
  if (postgres) {
    const rows = await postgres.searchEvents({
      range: "upcoming",
      limit: 25,
      now,
    })
    return rows.map((e) => ({
      name: e.name,
      startsAt: e.startsAt,
      placeName: e.placeName,
      url: e.url,
      priceMin: e.priceMin,
      priceMax: e.priceMax,
      hosts: e.hosts,
      hasPlace: e.hasPlace,
      hasCoverImage: e.hasCoverImage,
    }))
  }
  return []
}

/** Builds the WhatsApp-formatted Morning Organizer Brief for `#ops`. */
export async function buildMorningOrganizerBrief(options: {
  readonly engine: AgentEngine
  readonly opsChannelId: string
  readonly postgres?: LessLonelyPostgresClient
  readonly notion?: LessLonelyNotionClient
  readonly vibeCheckNotion?: LessLonelyNotionClient
  /** Replaces the plain count of pending vibe checks. */
  readonly signUpsSection?: () => Promise<string>
  readonly now?: Date
}): Promise<string> {
  const now = options.now ?? new Date()
  const dayStart = startOfTorontoDay(now)
  const weekEnd = new Date(dayStart.getTime() + 7 * 24 * 60 * 60_000)
  const vcClient = options.signUpsSection
    ? undefined
    : (options.vibeCheckNotion ?? options.notion)

  const [pendingProposals, upcomingAll, pendingVibeChecks] = await Promise.all([
    options.engine.proposals.listPending(options.opsChannelId),
    loadUpcomingDigestEvents(options.postgres, options.notion, now),
    vcClient
      ? vcClient
          .listGetInvolvedSubmissions()
          .then((subs) =>
            subs.filter(
              (s) => (s.status ?? "").trim().toLowerCase() === "pending"
            )
          )
          .catch(() => null)
      : Promise.resolve(null),
  ])

  const next7Days = upcomingAll.filter((e) => {
    if (!e.url || !e.startsAt) return false
    const d = parseStart(e.startsAt)
    return Boolean(d && d >= dayStart && d < weekEnd)
  })
  const missingMapPin = upcomingAll.filter((e) => !e.hasPlace)
  const missingCover = upcomingAll.filter((e) => !e.hasCoverImage)

  const todayLabel = new Intl.DateTimeFormat("en-CA", {
    timeZone: TORONTO_TIMEZONE,
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(now)

  const blocks: string[] = [`☀️ *Morning Organizer Brief* (${todayLabel})`]

  const queueLines: string[] = []
  if (pendingProposals.length > 0) {
    queueLines.push(
      `*Needs your 👍 (${pendingProposals.length})*`,
      ...pendingProposals.slice(0, 5).map((p) => `• ${p.summary}`)
    )
  }
  if (pendingVibeChecks !== null) {
    queueLines.push(
      pendingVibeChecks.length === 0
        ? "Pending vibe checks: 0 (all caught up)"
        : `Pending vibe checks: ${pendingVibeChecks.length}`
    )
  }
  if (
    pendingProposals.length === 0 &&
    pendingVibeChecks === null &&
    !options.signUpsSection
  ) {
    queueLines.push("Nothing waiting for approval right now.")
  }
  if (queueLines.length > 0) {
    blocks.push(queueLines.join("\n"))
  }
  if (options.signUpsSection) {
    blocks.push(
      await options
        .signUpsSection()
        .catch(() => "*Sign-ups*: I couldn't reach Notion just now.")
    )
  }

  if (next7Days.length > 0) {
    const eventLines = [
      `*Next 7 days (${next7Days.length} of ${upcomingAll.length} upcoming)*`,
      ...next7Days
        .slice(0, 5)
        .map((e) => `• ${e.name} (${formatTorontoTime(e.startsAt)})`),
    ]
    blocks.push(eventLines.join("\n"))
  } else {
    blocks.push(
      `*Next 7 days*: no gatherings scheduled yet (${upcomingAll.length} upcoming overall).`
    )
  }

  if (missingMapPin.length > 0 || missingCover.length > 0) {
    const parts: string[] = []
    if (missingMapPin.length > 0)
      parts.push(`${missingMapPin.length} missing map pin`)
    if (missingCover.length > 0)
      parts.push(`${missingCover.length} missing cover image`)
    blocks.push(`*Calendar health*: ${parts.join(", ")}`)
  }

  return blocks.join("\n\n")
}

/** Builds a warm, WhatsApp-formatted public "This Weekend in Toronto" roundup. Returns null if no events match. */
export async function buildWeekendEventsDigest(options: {
  readonly postgres?: LessLonelyPostgresClient
  readonly notion?: LessLonelyNotionClient
  readonly now?: Date
}): Promise<string | null> {
  const now = options.now ?? new Date()
  const window = getTorontoWeekendWindow(now)
  const all = await loadUpcomingDigestEvents(
    options.postgres,
    options.notion,
    now
  )
  const weekend = all.filter((e) => {
    if (!e.url || !e.startsAt) return false
    const s = parseStart(e.startsAt)
    return Boolean(s && s >= window.start && s < window.end)
  })
  if (weekend.length === 0) return null

  const countLabel = `${weekend.length} ${weekend.length === 1 ? "gathering" : "gatherings"}`
  const blocks: string[] = [
    `❄️ *This Weekend in Toronto*\n${countLabel} to warm up with around the city.`,
  ]
  for (const ev of weekend.slice(0, 10)) {
    const meta = [
      formatTorontoTime(ev.startsAt),
      formatPriceLabel(ev.priceMin, ev.priceMax),
      ev.placeName,
    ]
      .filter(Boolean)
      .join(" · ")
    const hostLine =
      ev.hosts.length > 0 ? `\nHosted by ${ev.hosts.join(", ")}` : ""
    blocks.push(`*${ev.name}*\n${meta}${hostLine}\n${ev.url}`)
  }
  blocks.push("Full winter calendar:\nhttps://lesslonely.to")
  return blocks.join("\n\n")
}

/** Builds a concise same-day Toronto event reminder. Returns null if nothing runs today. */
export async function buildDailyEventsReminder(options: {
  readonly postgres?: LessLonelyPostgresClient
  readonly notion?: LessLonelyNotionClient
  readonly now?: Date
}): Promise<string | null> {
  const now = options.now ?? new Date()
  const dayStart = startOfTorontoDay(now)
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000)
  const all = await loadUpcomingDigestEvents(
    options.postgres,
    options.notion,
    now
  )
  const todayEvents = all.filter((e) => {
    if (!e.url || !e.startsAt) return false
    const s = parseStart(e.startsAt)
    return Boolean(s && s >= dayStart && s < dayEnd)
  })
  if (todayEvents.length === 0) return null

  const countLabel = `${todayEvents.length} ${todayEvents.length === 1 ? "gathering" : "gatherings"}`
  const blocks: string[] = [`❄️ *Happening in Toronto today* (${countLabel})`]
  for (const ev of todayEvents.slice(0, 6)) {
    const meta = [
      formatTorontoTimeOnly(ev.startsAt),
      formatPriceLabel(ev.priceMin, ev.priceMax),
      ev.placeName,
    ]
      .filter(Boolean)
      .join(" · ")
    blocks.push(`*${ev.name}*\n${meta}${ev.url ? `\n${ev.url}` : ""}`)
  }
  blocks.push("https://lesslonely.to")
  return blocks.join("\n\n")
}

/**
 * Registers durable Toronto-timezone scheduled feeds:
 * - Weekday 09:00 Morning Organizer Brief in `#ops`
 * - Friday 11:00 Weekend Events Digest in `#events` (when `eventsChannelId` is configured)
 * - Daily 10:00 Today's Events Reminder in `#events` (when `eventsChannelId` is configured)
 */
export function registerLessLonelyFeeds(options: LessLonelyFeedsOptions): void {
  const {
    engine,
    surface,
    opsChannelId,
    eventsChannelId,
    postgres,
    notion,
    vibeCheckNotion,
    signUpsSection,
  } = options

  engine.scheduler.register({
    id: "lesslonely:morning-brief",
    schedule: {
      timezone: TORONTO_TIMEZONE,
      days: ["mon", "tue", "wed", "thu", "fri"],
      slots: [{ name: "morning", time: "09:00" }],
    },
    run: async () => {
      const text = await buildMorningOrganizerBrief({
        engine,
        opsChannelId,
        postgres,
        notion,
        vibeCheckNotion,
        signUpsSection,
      })
      await surface.sendMessage({ channelId: opsChannelId, text })
    },
  })

  if (eventsChannelId) {
    engine.scheduler.register({
      id: "lesslonely:weekend-digest",
      schedule: {
        timezone: TORONTO_TIMEZONE,
        days: ["fri"],
        slots: [{ name: "weekend", time: "11:00" }],
      },
      run: async () => {
        const text = await buildWeekendEventsDigest({ postgres, notion })
        if (!text) return
        const sent = await surface.sendMessage({
          channelId: eventsChannelId,
          text,
        })
        if (surface.pinMessage) {
          await surface
            .pinMessage({
              channelId: eventsChannelId,
              messageId: sent.messageId,
              durationSeconds: 7 * 24 * 3600,
            })
            .catch(() => {})
        }
      },
    })

    engine.scheduler.register({
      id: "lesslonely:daily-events-reminder",
      schedule: {
        timezone: TORONTO_TIMEZONE,
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        slots: [{ name: "midday", time: "10:00" }],
      },
      run: async () => {
        const text = await buildDailyEventsReminder({ postgres, notion })
        if (!text) return
        await surface.sendMessage({ channelId: eventsChannelId, text })
      },
    })
  }
}
