import { Pool } from "pg"
import { TORONTO_TIMEZONE } from "./contract.ts"
import type { NotionEventSummary, NotionHostSummary } from "./notion-client.ts"

export type EventQueryOptions = {
  readonly query?: string
  readonly category?: string
  readonly freeOnly?: boolean
  readonly range?: "today" | "week" | "upcoming" | "all"
  readonly limit?: number
  readonly now?: Date
}

type EventRow = {
  notionId: string
  name: string
  description: string
  type: string | null
  url: string | null
  place: { name?: string; address?: string } | null
  priceMin: string | number | null
  priceMax: string | number | null
  startsAt: Date | null
  endsAt: Date | null
  categories: string[] | null
  hosts: string[] | null
}

type HostRow = {
  notionId: string
  name: string
  type: string | null
  description: string
  instagramUrl: string | null
  lumaCalendarUrl: string | null
  websiteUrl: string | null
}

/** Computes Toronto start-of-day UTC instant matching `lesslonely.to`'s homepage publication window. */
export function startOfTorontoDay(now: Date = new Date()): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TORONTO_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  )
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    0,
    0,
    0
  )
  const offset = (at: number) => {
    const local = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: TORONTO_TIMEZONE,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(at)
        .map((p) => [p.type, p.value])
    )
    return (
      Date.UTC(
        Number(local.year),
        Number(local.month) - 1,
        Number(local.day),
        Number(local.hour),
        Number(local.minute),
        Number(local.second)
      ) - at
    )
  }
  const guess = wall - offset(wall)
  return new Date(wall - offset(guess))
}

/**
 * Formats event timestamps in `America/Toronto` without shifting date-only strings (`YYYY-MM-DD`)
 * backwards to 7:00 p.m. the previous evening.
 */
export function formatTorontoTime(isoOrDate: string | Date | null): string {
  if (!isoOrDate) return "Date TBA"
  if (
    typeof isoOrDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())
  ) {
    const [y, m, d] = isoOrDate.trim().split("-").map(Number) as [
      number,
      number,
      number,
    ]
    const noonUtc = new Date(Date.UTC(y, m - 1, d, 17, 0, 0))
    return (
      new Intl.DateTimeFormat("en-CA", {
        timeZone: TORONTO_TIMEZONE,
        weekday: "short",
        month: "short",
        day: "numeric",
      }).format(noonUtc) + " (all day)"
    )
  }
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate
  if (Number.isNaN(date.getTime())) return String(isoOrDate)
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TORONTO_TIMEZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date)
}

/**
 * Read-only PostgreSQL query client matching `lesslonely.to`'s Prisma schema.
 * Always connect with a least-privilege SELECT-only Postgres role when enabled.
 */
export class LessLonelyPostgresClient {
  private readonly pool: Pool

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 4,
      connectionTimeoutMillis: 5_000,
    })
  }

  async close(): Promise<void> {
    await this.pool.end()
  }

  async searchEvents(
    options: EventQueryOptions = {}
  ): Promise<(NotionEventSummary & { readonly hosts: readonly string[] })[]> {
    const dayStart = startOfTorontoDay(options.now ?? new Date())
    const limit = Math.max(1, Math.min(25, options.limit ?? 10))
    // Match lesslonely.to public homepage invariant: active Notion page + valid URL
    const where: string[] = [
      `e."hasNotionPage" = true`,
      `e.url IS NOT NULL`,
      `btrim(e.url) <> ''`,
    ]
    const params: unknown[] = []

    const range = options.range ?? "upcoming"
    if (range === "today") {
      params.push(dayStart, new Date(dayStart.getTime() + 24 * 60 * 60_000))
      where.push(
        `e."startsAt" >= $${params.length - 1} AND e."startsAt" < $${params.length}`
      )
    } else if (range === "week") {
      params.push(dayStart, new Date(dayStart.getTime() + 7 * 24 * 60 * 60_000))
      where.push(
        `e."startsAt" >= $${params.length - 1} AND e."startsAt" < $${params.length}`
      )
    } else if (range === "upcoming") {
      params.push(dayStart)
      where.push(
        `(e."startsAt" >= $${params.length} OR e."endsAt" >= $${params.length})`
      )
    }

    if (options.freeOnly) {
      where.push(
        `(COALESCE(e."priceMin", 0) = 0 AND COALESCE(e."priceMax", 0) = 0)`
      )
    }

    if (options.query?.trim()) {
      params.push(`%${options.query.trim()}%`)
      const idx = params.length
      where.push(
        `(e.name ILIKE $${idx} OR e.description ILIKE $${idx} OR COALESCE(e.place->>'name', '') ILIKE $${idx})`
      )
    }

    if (options.category?.trim()) {
      params.push(options.category.trim())
      where.push(
        `EXISTS (
          SELECT 1 FROM "_EventToEventCategory" ec
          JOIN "EventCategory" c ON c."notionId" = ec."B"
          WHERE ec."A" = e."notionId" AND LOWER(c.name) = LOWER($${params.length})
        )`
      )
    }

    params.push(limit)

    const sql = `
      SELECT
        e."notionId",
        e.name,
        e.description,
        e.type,
        e.url,
        e.place,
        e."priceMin",
        e."priceMax",
        e."startsAt",
        e."endsAt",
        COALESCE(
          (SELECT array_agg(c.name ORDER BY c.name)
           FROM "_EventToEventCategory" ec
           JOIN "EventCategory" c ON c."notionId" = ec."B"
           WHERE ec."A" = e."notionId"),
          ARRAY[]::text[]
        ) AS categories,
        COALESCE(
          (SELECT array_agg(h.name ORDER BY h.name)
           FROM "_EventToHost" eh
           JOIN "Host" h ON h."notionId" = eh."B"
           WHERE eh."A" = e."notionId" AND h."hasNotionPage" = true),
          ARRAY[]::text[]
        ) AS hosts
      FROM "Event" e
      WHERE ${where.join(" AND ")}
      ORDER BY e."startsAt" ASC NULLS LAST, e.name ASC
      LIMIT $${params.length}
    `

    const result = await this.pool.query<EventRow>(sql, params)
    return result.rows.map((row) => ({
      notionId: row.notionId,
      name: row.name,
      description: row.description,
      type: row.type,
      url: row.url,
      placeName: row.place?.name ?? row.place?.address ?? null,
      placeLat: null,
      placeLon: null,
      hasPlace: Boolean(row.place && (row.place.name || row.place.address)),
      hasCoverImage: true,
      priceMin: row.priceMin !== null ? Number(row.priceMin) : null,
      priceMax: row.priceMax !== null ? Number(row.priceMax) : null,
      startsAt: row.startsAt ? row.startsAt.toISOString() : null,
      endsAt: row.endsAt ? row.endsAt.toISOString() : null,
      categories: row.categories ?? [],
      hostIds: [],
      seriesId: null,
      hosts: row.hosts ?? [],
    }))
  }

  async listHosts(query?: string, limit = 20): Promise<NotionHostSummary[]> {
    const params: unknown[] = []
    const where: string[] = [`"hasNotionPage" = true`]
    if (query?.trim()) {
      params.push(`%${query.trim()}%`)
      where.push(
        `(name ILIKE $${params.length} OR description ILIKE $${params.length})`
      )
    }
    params.push(Math.max(1, Math.min(50, limit)))
    const result = await this.pool.query<HostRow>(
      `SELECT "notionId", name, type, description, "instagramUrl", "lumaCalendarUrl", "websiteUrl"
       FROM "Host"
       WHERE ${where.join(" AND ")}
       ORDER BY name ASC
       LIMIT $${params.length}`,
      params
    )
    return result.rows
  }
}
