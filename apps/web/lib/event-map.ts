import { parsePageParam } from "./pagination.ts"
import { torontoDateTime, torontoStartOfDay } from "./toronto.ts"

export type EventViewMode = "list" | "map"
export type EventWhenFilter = "all" | "today" | "week" | "next-week" | "later"
export type EventPriceFilter = "all" | "free"

export type HomepageFilters = {
  view: EventViewMode
  categoryId: string | null
  when: EventWhenFilter
  day: string | null
  price: EventPriceFilter
  q: string
  page: number
}

export type DateRibbonDay = {
  /** ISO calendar date in America/Toronto (YYYY-MM-DD). */
  key: string
  weekday: string
  dayNum: string
  isToday: boolean
  count: number
}

export type DateRibbonSummary = {
  allCount: number
  days: DateRibbonDay[]
  nextWeek: { count: number; rangeLabel: string }
  later: { count: number; rangeLabel: string }
}

export type EventPlace = {
  lat: number
  lon: number
  name: string | null
  address: string | null
}

export type MapEventHost = {
  notionId: string
  name: string
}

export type MapEventCategory = {
  notionId: string
  name: string
  color: string
}

/** Plain JSON-serializable event projection passed from Server Component to Map UI. */
export type MapEvent = {
  notionId: string
  name: string
  description: string
  url: string
  startsAtIso: string | null
  endsAtIso?: string | null
  seriesId?: string | null
  seriesName?: string | null
  coverImageUrls: string[]
  priceMin: number | null
  priceMax: number | null
  place: EventPlace
  hosts: MapEventHost[]
  categories: MapEventCategory[]
}

export type VenueSeriesGroup = {
  key: string
  seriesId: string | null
  seriesName: string | null
  isRecurring: boolean
  events: MapEvent[]
}

export type VenueCluster = {
  id: string
  lat: number
  lon: number
  venueName: string
  address: string | null
  events: MapEvent[]
  primaryColor: string
  hasFreeEvent: boolean
  /** True when all events at this venue belong to one recurring EventSeries. */
  isRecurringSeriesOnly: boolean
  /** Number of distinct series / standalone events at this venue. */
  distinctGroupCount: number
}

export const TORONTO_CENTER: readonly [lon: number, lat: number] = [
  -79.3832, 43.6532,
]

function firstParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined
}

const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function parseHomepageFilters(searchParams: {
  view?: string | string[]
  category?: string | string[]
  when?: string | string[]
  day?: string | string[]
  price?: string | string[]
  q?: string | string[]
  page?: string | string[]
}): HomepageFilters {
  const rawView = firstParam(searchParams.view)
  const rawCategory = firstParam(searchParams.category)
  const rawWhen = firstParam(searchParams.when)
  const rawDay = firstParam(searchParams.day)
  const rawPrice = firstParam(searchParams.price)
  const rawQuery = firstParam(searchParams.q)

  const day = rawDay && ISO_DAY_PATTERN.test(rawDay) ? rawDay : null
  const validWhen: EventWhenFilter =
    rawWhen === "today" ||
    rawWhen === "week" ||
    rawWhen === "next-week" ||
    rawWhen === "later"
      ? rawWhen
      : "all"
  const q = rawQuery
    ? rawQuery.replaceAll("\0", "").trim().replace(/\s+/g, " ").slice(0, 100)
    : ""

  return {
    view: rawView === "map" ? "map" : "list",
    categoryId: rawCategory && !rawCategory.includes("\0") ? rawCategory : null,
    when: day ? "all" : validWhen,
    day,
    price: rawPrice === "free" ? "free" : "all",
    q,
    page: parsePageParam(searchParams.page),
  }
}

/**
 * Summarizes upcoming event counts across individual days in the next 7 days,
 * Next week (days 7-13), and Later (day 14+) in America/Toronto time.
 */
export function buildDateRibbonSummary(
  startsAtList: Array<Date | string | null | undefined>,
  now?: Date
): DateRibbonSummary {
  const today = torontoStartOfDay(now ? torontoDateTime(now) : undefined)
  const dayBuckets = new Map<string, DateRibbonDay>()
  let nextWeekCount = 0
  let laterCount = 0
  let laterMinDate: ReturnType<typeof torontoDateTime> | null = null
  let laterMaxDate: ReturnType<typeof torontoDateTime> | null = null
  let allCount = 0

  for (const raw of startsAtList) {
    if (!raw) continue
    const dt = torontoDateTime(typeof raw === "string" ? new Date(raw) : raw)
    const eventDay = torontoStartOfDay(dt)
    const diffDays = Math.round(eventDay.diff(today, "days").days)
    if (diffDays < 0) continue

    allCount += 1

    if (diffDays <= 6) {
      const key = eventDay.toISODate()
      if (!key) continue
      const existing = dayBuckets.get(key)
      if (existing) {
        existing.count += 1
      } else {
        dayBuckets.set(key, {
          key,
          weekday: eventDay.toFormat("ccc"),
          dayNum: eventDay.toFormat("d"),
          isToday: diffDays === 0,
          count: 1,
        })
      }
    } else if (diffDays <= 13) {
      nextWeekCount += 1
    } else {
      laterCount += 1
      if (!laterMinDate || eventDay < laterMinDate) laterMinDate = eventDay
      if (!laterMaxDate || eventDay > laterMaxDate) laterMaxDate = eventDay
    }
  }

  const nextWeekStart = today.plus({ days: 7 })
  const nextWeekEnd = today.plus({ days: 13 })
  const nextWeekRangeLabel =
    nextWeekStart.month === nextWeekEnd.month
      ? `${nextWeekStart.toFormat("MMM d")}–${nextWeekEnd.toFormat("d")}`
      : `${nextWeekStart.toFormat("MMM d")}–${nextWeekEnd.toFormat("MMM d")}`

  let laterRangeLabel = "Later"
  if (laterMinDate && laterMaxDate) {
    const startMonth = laterMinDate.toFormat("MMM")
    const endMonth = laterMaxDate.toFormat("MMM")
    laterRangeLabel =
      startMonth === endMonth ? startMonth : `${startMonth}–${endMonth}`
  }

  const days = [...dayBuckets.values()].sort((a, b) =>
    a.key.localeCompare(b.key)
  )

  return {
    allCount,
    days,
    nextWeek: { count: nextWeekCount, rangeLabel: nextWeekRangeLabel },
    later: { count: laterCount, rangeLabel: laterRangeLabel },
  }
}

/** Tests whether a single event start timestamp matches the active when/day filter in Toronto time. */
export function matchesDateFilter(
  startsAt: Date | null | undefined,
  filters: Pick<HomepageFilters, "when" | "day">,
  now?: Date
): boolean {
  if (!startsAt) return filters.when === "all" && !filters.day
  const today = torontoStartOfDay(now ? torontoDateTime(now) : undefined)
  const eventDay = torontoStartOfDay(torontoDateTime(startsAt))
  const diffDays = Math.round(eventDay.diff(today, "days").days)
  if (diffDays < 0) return false

  if (filters.day) {
    return eventDay.toISODate() === filters.day
  }
  if (filters.when === "today") return diffDays === 0
  if (filters.when === "week") return diffDays <= 6
  if (filters.when === "next-week") return diffDays >= 7 && diffDays <= 13
  if (filters.when === "later") return diffDays >= 14
  return true
}

export function parseEventPlace(place: unknown): EventPlace | null {
  if (!place || typeof place !== "object" || Array.isArray(place)) return null
  const record = place as Record<string, unknown>
  const lat = record.lat
  const lon = record.lon

  if (
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null
  }

  const name =
    typeof record.name === "string" && record.name.trim()
      ? record.name.trim()
      : null
  const address =
    typeof record.address === "string" && record.address.trim()
      ? record.address.trim()
      : null

  return { lat, lon, name, address }
}

export function isFreeEvent(
  priceMin: number | null | undefined,
  priceMax: number | null | undefined
): boolean {
  return (priceMin ?? 0) === 0 && (priceMax ?? 0) === 0
}

/**
 * Groups events occurring at the same venue (~11m coordinate precision) so
 * multi-event hubs render as a single numbered pin instead of overlapping markers.
 */
export function groupEventsByVenue(events: MapEvent[]): VenueCluster[] {
  const clusters = new Map<string, VenueCluster>()

  for (const event of events) {
    const key = `${event.place.lat.toFixed(4)},${event.place.lon.toFixed(4)}`
    const existing = clusters.get(key)
    const eventIsFree = isFreeEvent(event.priceMin, event.priceMax)

    if (existing) {
      existing.events.push(event)
      if (eventIsFree) existing.hasFreeEvent = true
      if (!existing.address && event.place.address) {
        existing.address = event.place.address
      }
      continue
    }

    const venueName =
      event.place.name ??
      event.place.address?.split(",")[0]?.trim() ??
      "Toronto venue"

    clusters.set(key, {
      id: key,
      lat: event.place.lat,
      lon: event.place.lon,
      venueName,
      address: event.place.address,
      events: [event],
      primaryColor: event.categories[0]?.color ?? "default",
      hasFreeEvent: eventIsFree,
      isRecurringSeriesOnly: false,
      distinctGroupCount: 1,
    })
  }

  return [...clusters.values()].map((cluster) => {
    const sorted = [...cluster.events].sort((a, b) => {
      if (a.startsAtIso && b.startsAtIso) {
        return a.startsAtIso.localeCompare(b.startsAtIso)
      }
      if (a.startsAtIso) return -1
      if (b.startsAtIso) return 1
      return a.name.localeCompare(b.name)
    })
    const groups = groupVenueEventsBySeries(sorted)
    const isRecurringSeriesOnly =
      sorted.length > 1 && groups.length === 1 && groups[0].isRecurring

    return {
      ...cluster,
      events: sorted,
      isRecurringSeriesOnly,
      distinctGroupCount: groups.length,
    }
  })
}

/**
 * Collapses events sharing a Notion EventSeries at the same venue into a single
 * recurring group while keeping standalone events separate.
 */
export function groupVenueEventsBySeries(
  events: MapEvent[]
): VenueSeriesGroup[] {
  const groups = new Map<string, VenueSeriesGroup>()

  for (const event of events) {
    const key = event.seriesId ? `series:${event.seriesId}` : event.notionId
    const existing = groups.get(key)
    if (existing) {
      existing.events.push(event)
      existing.isRecurring = true
      continue
    }
    groups.set(key, {
      key,
      seriesId: event.seriesId ?? null,
      seriesName: event.seriesName ?? null,
      isRecurring: false,
      events: [event],
    })
  }

  return [...groups.values()]
}

/** Formats a compact Toronto date range for multi-date venues (e.g. "Dec 15 – Jan 19"). */
export function formatVenueDateSpan(events: MapEvent[]): string | null {
  const dated = events
    .map((event) => (event.startsAtIso ? new Date(event.startsAtIso) : null))
    .filter((date): date is Date => date !== null)
    .sort((a, b) => a.getTime() - b.getTime())

  if (dated.length < 2) return null
  const first = torontoDateTime(dated[0])
  const last = torontoDateTime(dated[dated.length - 1])
  if (first.hasSame(last, "day")) return null
  if (first.month === last.month && first.year === last.year) {
    return `${first.toFormat("MMM d")} – ${last.toFormat("d")}`
  }
  return `${first.toFormat("MMM d")} – ${last.toFormat("MMM d")}`
}

export type MapDirectionsPlatform = "ios" | "android" | "desktop"

export function detectDirectionsPlatform(
  userAgent: string,
  maxTouchPoints = 0
): MapDirectionsPlatform {
  if (
    /iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)
  ) {
    return "ios"
  }
  if (/Android/i.test(userAgent)) {
    return "android"
  }
  return "desktop"
}

function formatDestinationQuery(place: EventPlace): string {
  return place.address
    ? place.address
    : place.name
      ? `${place.name}, ${place.lat},${place.lon}`
      : `${place.lat},${place.lon}`
}

/** Google Maps Universal Link straight into turn-by-turn / transit directions. */
export function googleMapsDirectionsUrl(place: EventPlace): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    formatDestinationQuery(place)
  )}`
}

/** Apple Maps Universal Link that launches the native Apple Maps app on iOS/iPadOS/macOS. */
export function appleMapsDirectionsUrl(place: EventPlace): string {
  const params = new URLSearchParams({
    daddr: formatDestinationQuery(place),
    ll: `${place.lat},${place.lon}`,
  })
  if (place.name) {
    params.set("q", place.name)
  }
  return `https://maps.apple.com/?${params.toString()}`
}

/** Default directions URL: Apple Maps on iOS, Google Maps on Android/desktop. */
export function directionsUrl(
  place: EventPlace,
  platform: MapDirectionsPlatform = "desktop"
): string {
  return platform === "ios"
    ? appleMapsDirectionsUrl(place)
    : googleMapsDirectionsUrl(place)
}

export function haversineKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return ""
  if (km < 1) {
    const meters = Math.max(50, Math.round((km * 1000) / 50) * 50)
    return `${meters} m away`
  }
  return `${km.toFixed(1)} km away`
}

/** Strips a leading duplicate venue name from Notion place addresses (e.g. "Creeds Coffee Bar, 450 Dupont St" -> "450 Dupont St"). */
export function formatVenueAddress(
  venueName: string,
  address: string | null
): string | null {
  if (!address) return null
  const trimmed = address.trim()
  if (!trimmed) return null
  const prefix = `${venueName.trim()},`
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    const stripped = trimmed.slice(prefix.length).trim()
    return stripped || trimmed
  }
  return trimmed
}
