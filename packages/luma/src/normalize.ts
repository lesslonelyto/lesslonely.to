import type { LumaEntry, LumaEventDetails } from "./client.ts"

export type LumaHost = {
  /** Null for hosts of events that live outside Luma. */
  lumaId: string | null
  name: string
  bio: string
  instagramUrl: string | null
  websiteUrl: string | null
  avatarUrl: string | null
}

export type LumaEvent = {
  lumaId: string
  url: string
  name: string
  startsAt: string
  endsAt: string | null
  type: "In-Person" | "Virtual" | null
  /** Null when there is no address or Luma only shows it to approved guests. */
  place: { name: string; address: string; lat: number; lon: number } | null
  addressHidden: boolean
  coverUrl: string | null
  /** Undefined when Luma does not know the price (events outside Luma). */
  price: { min: number | null; max: number | null } | undefined
  /** A ticket is sold in a currency other than CAD, so the price needs a person. */
  foreignCurrency: boolean
  soldOut: boolean
  isPrivate: boolean
  description: string
  hosts: LumaHost[]
}

export const cleanText = (value: string) =>
  value.replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, "").trim()

/** Luma descriptions are ProseMirror documents. */
export function descriptionText(node: unknown): string {
  const render = (value: unknown): string => {
    if (!value || typeof value !== "object") return ""
    const { type, text, content } = value as {
      type?: string
      text?: string
      content?: unknown[]
    }
    if (type === "text") return text ?? ""
    if (type === "hard_break") return "\n"
    const inner = (Array.isArray(content) ? content : []).map(render).join("")
    return type === "paragraph" || type === "heading" ? `${inner}\n` : inner
  }
  return cleanText(render(node).replace(/\n{2,}/g, "\n"))
}

export function addDuration(start: string, duration: string): string | null {
  const match =
    /^P(?:0Y)?(?:0M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(
      duration
    )
  if (!match) return null
  const [days, hours, minutes, seconds] = match
    .slice(1)
    .map((part) => Number(part ?? 0))
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds
  return total > 0
    ? new Date(Date.parse(start) + total * 1000).toISOString()
    : null
}

function eventType(locationType: string | null | undefined, hasPlace: boolean) {
  if (locationType === "offline" || hasPlace) return "In-Person"
  if (!locationType || locationType === "unknown") return null
  return "Virtual"
}

export function ticketPrice(ticketTypes: LumaEventDetails["ticket_types"]) {
  const tickets = ticketTypes.filter(
    (ticket) => !ticket.is_hidden && !ticket.is_disabled
  )
  const paid = tickets.filter((ticket) => ticket.type !== "free")
  const hasFree = tickets.length > paid.length
  const foreignCurrency = paid.some(
    (ticket) => ticket.currency && ticket.currency.toLowerCase() !== "cad"
  )
  // Attending is free when the only paid tickets are pay-what-you-like
  // contributions beside a free one. The calendar's convention for free is blank.
  if (hasFree && paid.every((ticket) => ticket.is_flexible)) {
    return { price: { min: null, max: null }, foreignCurrency }
  }
  const amounts = paid
    .map((ticket) => ticket.cents)
    .filter((cents) => typeof cents === "number")
    .map((cents) => cents / 100)
  if (!amounts.length) return { price: undefined, foreignCurrency }
  return {
    price: {
      min: hasFree ? 0 : Math.min(...amounts),
      max: Math.max(...amounts),
    },
    foreignCurrency,
  }
}

function instagramUrl(handle: string | null | undefined) {
  const name = handle?.trim().replace(/^@/, "")
  return name && /^[\w.]+$/.test(name)
    ? `https://www.instagram.com/${name}/`
    : null
}

export function normalizeEntry(
  entry: LumaEntry,
  details: LumaEventDetails | null
): LumaEvent {
  const event = details?.event ?? entry.event
  const geo = event.geo_address_info
  const addressHidden =
    geo?.mode === "obfuscated" || event.geo_address_visibility === "guests-only"
  // Never carry over the approximate point Luma shows for hidden addresses.
  const place =
    !addressHidden && event.coordinate && geo?.full_address
      ? {
          name: geo.address || geo.full_address,
          address: geo.full_address,
          lat: event.coordinate.latitude,
          lon: event.coordinate.longitude,
        }
      : null
  // Outside events have no tickets on Luma, only the calendar's own Free tag.
  const taggedFree = (entry.tags ?? []).some((tag) => tag.name === "Free")
  const { price, foreignCurrency } = details
    ? ticketPrice(details.ticket_types)
    : {
        price: taggedFree ? { min: null, max: null } : undefined,
        foreignCurrency: false,
      }
  const externalHost = event.host ? cleanText(event.host) : ""
  return {
    lumaId: entry.api_id,
    url: /^https?:\/\//.test(event.url)
      ? event.url
      : `https://luma.com/${event.url}`,
    name: cleanText(event.name),
    startsAt: event.start_at,
    endsAt:
      event.end_at ??
      (event.duration_interval
        ? addDuration(event.start_at, event.duration_interval)
        : null),
    type: eventType(event.location_type, Boolean(place)),
    place,
    addressHidden,
    coverUrl: event.cover_url ?? null,
    price,
    foreignCurrency,
    soldOut: details?.sold_out ?? false,
    isPrivate: Boolean(event.visibility && event.visibility !== "public"),
    description: descriptionText(details?.description_mirror),
    hosts: [
      ...(details?.hosts ?? entry.hosts ?? [])
        .filter((host) => host.name?.trim())
        .map((host) => ({
          lumaId: host.api_id,
          name: cleanText(host.name ?? ""),
          bio: cleanText(host.bio_short ?? ""),
          instagramUrl: instagramUrl(host.instagram_handle),
          websiteUrl: host.website || null,
          avatarUrl: host.avatar_url?.includes("/avatars-default/")
            ? null
            : (host.avatar_url ?? null),
        })),
      ...(externalHost
        ? [
            {
              lumaId: null,
              name: externalHost,
              bio: "",
              instagramUrl: null,
              websiteUrl: null,
              avatarUrl: null,
            },
          ]
        : []),
    ],
  }
}
