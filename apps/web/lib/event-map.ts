export type EventViewMode = "list" | "map"
export type EventWhenFilter = "all" | "today" | "week"
export type EventPriceFilter = "all" | "free"

export type HomepageFilters = {
  view: EventViewMode
  categoryId: string | null
  when: EventWhenFilter
  price: EventPriceFilter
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
  coverImageUrls: string[]
  priceMin: number | null
  priceMax: number | null
  place: EventPlace
  hosts: MapEventHost[]
  categories: MapEventCategory[]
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
}

export const TORONTO_CENTER: readonly [lon: number, lat: number] = [
  -79.3832, 43.6532,
]

function firstParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined
}

export function parseHomepageFilters(searchParams: {
  view?: string | string[]
  category?: string | string[]
  when?: string | string[]
  price?: string | string[]
}): HomepageFilters {
  const rawView = firstParam(searchParams.view)
  const rawCategory = firstParam(searchParams.category)
  const rawWhen = firstParam(searchParams.when)
  const rawPrice = firstParam(searchParams.price)

  return {
    view: rawView === "map" ? "map" : "list",
    categoryId: rawCategory && !rawCategory.includes("\0") ? rawCategory : null,
    when: rawWhen === "today" || rawWhen === "week" ? rawWhen : "all",
    price: rawPrice === "free" ? "free" : "all",
  }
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
    })
  }

  return [...clusters.values()].map((cluster) => ({
    ...cluster,
    events: [...cluster.events].sort((a, b) => {
      if (a.startsAtIso && b.startsAtIso) {
        return a.startsAtIso.localeCompare(b.startsAtIso)
      }
      if (a.startsAtIso) return -1
      if (b.startsAtIso) return 1
      return a.name.localeCompare(b.name)
    }),
  }))
}

export function directionsUrl(place: EventPlace): string {
  const query = place.address
    ? place.address
    : place.name
      ? `${place.name}, ${place.lat},${place.lon}`
      : `${place.lat},${place.lon}`
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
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
