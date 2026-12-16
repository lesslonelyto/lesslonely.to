import { parseEventPlace } from "@/lib/event-map"
import {
  formatRelativeEventTime,
  torontoDateTime,
  torontoStartOfDay,
} from "@/lib/toronto"
import {
  database,
  normalizeSearchQuery,
  searchEventIds,
  searchHostIds,
} from "@lesslonely/db"
import { NextResponse, type NextRequest } from "next/server"

export const dynamic = "force-dynamic"

export type LiveSearchEventHit = {
  notionId: string
  name: string
  url: string
  dateLabel: string
  relativeLabel: string | null
  venueName: string | null
  lat: number | null
  lon: number | null
  hostNames: string[]
  isFree: boolean
}

export type LiveSearchHostHit = {
  notionId: string
  name: string
  description: string
}

export type LiveSearchResponse = {
  query: string
  totalEvents: number
  totalHosts: number
  events: LiveSearchEventHit[]
  hosts: LiveSearchHostHit[]
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl
  const query = normalizeSearchQuery(searchParams.get("q"))
  const scope = searchParams.get("scope") ?? "all"

  if (!query) {
    return NextResponse.json<LiveSearchResponse>({
      query: "",
      totalEvents: 0,
      totalHosts: 0,
      events: [],
      hosts: [],
    })
  }

  const db = database()
  const today = torontoStartOfDay()
  const includeEvents = scope !== "hosts"
  const includeHosts = scope !== "events"

  const [eventMatches, hostMatches] = await Promise.all([
    includeEvents
      ? searchEventIds(db, query, today.toJSDate())
      : Promise.resolve([]),
    includeHosts ? searchHostIds(db, query) : Promise.resolve([]),
  ])

  const topEventIds = eventMatches.slice(0, 6).map((m) => m.notionId)
  const topHostIds = hostMatches.slice(0, 4).map((m) => m.notionId)

  const [rawEvents, rawHosts] = await Promise.all([
    topEventIds.length > 0
      ? db.event.findMany({
          where: { notionId: { in: topEventIds } },
          select: {
            notionId: true,
            name: true,
            url: true,
            startsAt: true,
            endsAt: true,
            place: true,
            priceMin: true,
            priceMax: true,
            hosts: {
              where: { hasNotionPage: true },
              select: { name: true },
              orderBy: [{ name: "asc" }, { notionId: "asc" }],
            },
          },
        })
      : Promise.resolve([]),
    topHostIds.length > 0
      ? db.host.findMany({
          where: { notionId: { in: topHostIds } },
          select: {
            notionId: true,
            name: true,
            description: true,
          },
        })
      : Promise.resolve([]),
  ])

  const eventRank = new Map(eventMatches.map((m, idx) => [m.notionId, idx]))
  const hostRank = new Map(hostMatches.map((m, idx) => [m.notionId, idx]))

  const events: LiveSearchEventHit[] = rawEvents
    .filter((event) => typeof event.url === "string")
    .sort(
      (a, b) =>
        (eventRank.get(a.notionId) ?? 0) - (eventRank.get(b.notionId) ?? 0)
    )
    .map((event) => {
      const place = parseEventPlace(event.place)
      const start = event.startsAt
      const dateLabel = start
        ? `${torontoDateTime(start).toFormat("ccc, MMM d")} · ${torontoDateTime(start).toFormat("h:mm a", { locale: "en-US" })}`
        : "Date TBA"
      const relativeLabel = start
        ? formatRelativeEventTime(start, { endsAt: event.endsAt })
        : null
      const isFree =
        (event.priceMin?.toNumber() ?? 0) === 0 &&
        (event.priceMax?.toNumber() ?? 0) === 0

      return {
        notionId: event.notionId,
        name: event.name,
        url: event.url ?? "",
        dateLabel,
        relativeLabel,
        venueName: place?.name ?? place?.address?.split(",")[0]?.trim() ?? null,
        lat: place?.lat ?? null,
        lon: place?.lon ?? null,
        hostNames: event.hosts.map((h) => h.name),
        isFree,
      }
    })

  const hosts: LiveSearchHostHit[] = rawHosts
    .sort(
      (a, b) =>
        (hostRank.get(a.notionId) ?? 0) - (hostRank.get(b.notionId) ?? 0)
    )
    .map((host) => ({
      notionId: host.notionId,
      name: host.name,
      description: host.description,
    }))

  return NextResponse.json<LiveSearchResponse>({
    query,
    totalEvents: eventMatches.length,
    totalHosts: hostMatches.length,
    events,
    hosts,
  })
}
