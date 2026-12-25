import { NOTION_SOURCES } from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import { cleanText, type LumaEvent, type LumaHost } from "./normalize.ts"

type NotionProperty = { id: string; type: string; [key: string]: unknown }
export type NotionPage = {
  id: string
  properties: Record<string, NotionProperty>
}
type Place = { name?: string; address?: string; lat: number; lon: number }

/** Written by a person or a model for new events. Never applied to existing ones. */
export type Drafts = Record<
  string,
  { description: string; categories: string[] }
>

export type EventFields = {
  name: string
  when: { start: string; end: string | null }
  type: string | null
  place: Place | null
  coverUrl: string | null
  price: { min: number | null; max: number | null }
  hostIds: string[]
}

export type EventUpdate = {
  pageId: string
  name: string
  url: string
  set: Partial<EventFields>
  /** Readable before and after, keyed by field. */
  changes: Record<string, { from: string; to: string }>
}

export type EventCreate = {
  lumaId: string
  url: string
  fields: EventFields
  seriesId: string | null
  description: string
  categories: string[]
  drafted: boolean
}

export type Flag = {
  kind:
    | "link-gone"
    | "private-on-luma"
    | "not-on-calendar"
    | "address-hidden"
    | "price-unknown"
    | "host-maybe-same"
    | "held-back"
    | "new-host"
  name: string
  url: string
  detail: string
}

export type SyncPlan = {
  unchanged: number
  updates: EventUpdate[]
  creates: EventCreate[]
  newHosts: (LumaHost & { id: string })[]
  flags: Flag[]
}

const torontoDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})
const torontoTime = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
})
export const dayOf = (value: string | Date) =>
  torontoDay.format(new Date(value))
const timeOf = (value: string | null) =>
  value ? torontoTime.format(new Date(value)) : "none"

export function snapshotPages(
  snapshot: NotionSnapshot,
  source: keyof typeof NOTION_SOURCES
): NotionPage[] {
  return snapshot.sources[source].pages.flatMap(
    (page) => (page as { results: NotionPage[] }).results
  )
}

export function readProperty<Value>(
  page: NotionPage,
  [id, type]: readonly [string, string]
): Value {
  const property = Object.values(page.properties).find(
    (candidate) => candidate.id === id
  )
  if (!property || property.type !== type) {
    throw new Error(`Notion page ${page.id} is missing property ${id}.`)
  }
  return property[type] as Value
}

const plainText = (parts: { plain_text: string }[]) =>
  cleanText(parts.map((part) => part.plain_text).join(""))

const eventFields = NOTION_SOURCES.events.fields
const hostFields = NOTION_SOURCES.hosts.fields

function readEvent(page: NotionPage) {
  const files = readProperty<{ external?: { url: string } }[]>(
    page,
    eventFields.coverImages
  )
  const relation = (field: readonly [string, string]) =>
    readProperty<{ id: string }[]>(page, field).map(({ id }) => id)
  return {
    pageId: page.id,
    name: plainText(readProperty(page, eventFields.name)),
    url: readProperty<string | null>(page, eventFields.url),
    when: readProperty<{ start: string; end: string | null } | null>(
      page,
      eventFields.when
    ),
    type:
      readProperty<{ name: string } | null>(page, eventFields.type)?.name ??
      null,
    place: readProperty<Place | null>(page, eventFields.place),
    covers: files.flatMap((file) => (file.external ? [file.external.url] : [])),
    priceMin: readProperty<number | null>(page, eventFields.priceMin),
    priceMax: readProperty<number | null>(page, eventFields.priceMax),
    hostIds: relation(eventFields.hosts),
    seriesId: relation(eventFields.series)[0] ?? null,
  }
}
type NotionEvent = ReturnType<typeof readEvent>

export function lumaSlug(url: string | null): string | null {
  const parsed = url ? URL.parse(url) : null
  if (!parsed || !/^(www\.)?(luma\.com|lu\.ma)$/.test(parsed.hostname)) {
    return null
  }
  return parsed.pathname.split("/")[1] || null
}

const nameKey = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")

/** "Social Reading Night #41" and "#42" share a key; "(Dec 24th)" is dropped too. */
export const seriesKey = (value: string) =>
  nameKey(
    value
      .replace(/#\s*\d+.*$/, "")
      .replace(/\([^)]*\)/g, "")
      .replace(
        /\b(\d+(st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\b/gi,
        ""
      )
  )

function metresBetween(a: Place, b: Place) {
  const north = (a.lat - b.lat) * 111_320
  const east =
    (a.lon - b.lon) *
    111_320 *
    Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180)
  return Math.hypot(north, east)
}

const coverKey = (url: string) => url.split("?")[0].split("/").at(-1)
const priceLabel = (min: number | null, max: number | null) =>
  !min && !max
    ? "free"
    : [min, max].map((v) => (v === null ? "blank" : `$${v}`)).join(" to ")
const instagramKey = (url: string | null) =>
  url
    ? (URL.parse(url)?.pathname.split("/")[1]?.toLowerCase() ?? null) || null
    : null

/**
 * Works out what Notion would need to match Luma. Pure: it cannot write anywhere.
 *
 * Luma owns the facts (name, time, place, cover, price). People own the short
 * description, categories and series of events that already exist. Events that
 * disappear from Luma are flagged for a person, never removed.
 */
export function planChanges(options: {
  snapshot: NotionSnapshot
  /** Upcoming events on the Luma calendar. */
  luma: LumaEvent[]
  /** Upcoming Notion events absent from the calendar; null when the page is gone. */
  offCalendar: Map<string, LumaEvent | null>
  drafts: Drafts
  newHostId: (host: LumaHost) => string
  /** Slugs or Luma ids of new events to leave out until a person decides. */
  hold?: Set<string>
  now?: Date
}): SyncPlan {
  const { snapshot, luma, offCalendar, drafts, newHostId } = options
  const today = dayOf(options.now ?? new Date())
  const flags: Flag[] = []
  const updates: EventUpdate[] = []
  const creates: EventCreate[] = []
  const newHosts = new Map<string, LumaHost & { id: string }>()
  let unchanged = 0

  const notionEvents = snapshotPages(snapshot, "events").map(readEvent)
  const upcoming = (event: NotionEvent) =>
    event.when !== null && dayOf(event.when.start) >= today

  const hostIds = new Map<string, string>()
  const hostNames = new Map<string, string>()
  for (const page of snapshotPages(snapshot, "hosts")) {
    const name = plainText(readProperty(page, hostFields.name))
    hostNames.set(page.id, name)
    hostIds.set(`name:${nameKey(name)}`, page.id)
    const handle = instagramKey(readProperty(page, hostFields.instagramUrl))
    if (handle && !hostIds.has(`ig:${handle}`)) {
      hostIds.set(`ig:${handle}`, page.id)
    }
  }
  const resolveHost = (host: LumaHost, event: LumaEvent) => {
    const handle = instagramKey(host.instagramUrl)
    const known =
      hostIds.get(`name:${nameKey(host.name)}`) ??
      (handle ? hostIds.get(`ig:${handle}`) : undefined)
    if (known) return known
    // "Sam Lee" and "Sam Lee Wellness & Events" are probably the same host.
    const key = nameKey(host.name)
    const similar = [...hostNames].find(([, name]) => {
      const other = nameKey(name)
      const [short, long] =
        other.length < key.length ? [other, key] : [key, other]
      return short.length >= 5 && long.startsWith(short)
    })
    if (similar) {
      const [id, name] = similar
      hostIds.set(`name:${key}`, id)
      flags.push({
        kind: "host-maybe-same",
        name: host.name,
        url: event.url,
        detail: `Treated as the existing host "${name}". Correct?`,
      })
      return id
    }
    const id = newHostId(host)
    hostIds.set(`name:${nameKey(host.name)}`, id)
    hostNames.set(id, host.name)
    newHosts.set(id, { ...host, id })
    flags.push({
      kind: "new-host",
      name: host.name,
      url: event.url,
      detail: `New host page needed for "${event.name}". Person or organization is not known.`,
    })
    return id
  }

  const seriesByKey = new Map<string, string>()
  for (const event of notionEvents) {
    if (event.seriesId) seriesByKey.set(seriesKey(event.name), event.seriesId)
  }

  const bySlug = new Map<string, NotionEvent>()
  for (const event of notionEvents) {
    const slug = lumaSlug(event.url)
    if (slug) bySlug.set(slug, event)
  }
  const matched = new Set<string>()
  const findMatch = (event: LumaEvent) => {
    const slug = lumaSlug(event.url)
    const bySameSlug = slug ? bySlug.get(slug) : undefined
    if (bySameSlug) return bySameSlug
    // Events outside Luma can share one link across dates, and a Luma link can
    // be renamed, so fall back to the same name on the same day.
    return notionEvents.find(
      (candidate) =>
        !matched.has(candidate.pageId) &&
        candidate.when !== null &&
        dayOf(candidate.when.start) === dayOf(event.startsAt) &&
        nameKey(candidate.name) === nameKey(event.name)
    )
  }

  const compare = (current: NotionEvent, event: LumaEvent) => {
    const set: Partial<EventFields> = {}
    const changes: EventUpdate["changes"] = {}
    if (current.name !== event.name) {
      set.name = event.name
      changes.name = { from: current.name, to: event.name }
    }
    const sameInstant = (a: string | null, b: string | null) =>
      a === null || b === null ? a === b : Date.parse(a) === Date.parse(b)
    if (
      !sameInstant(current.when?.start ?? null, event.startsAt) ||
      (event.endsAt !== null &&
        !sameInstant(current.when?.end ?? null, event.endsAt))
    ) {
      set.when = { start: event.startsAt, end: event.endsAt }
      changes.when = {
        from: `${timeOf(current.when?.start ?? null)} to ${timeOf(current.when?.end ?? null)}`,
        to: `${timeOf(event.startsAt)} to ${timeOf(event.endsAt)}`,
      }
    }
    if (event.type && current.type !== event.type) {
      set.type = event.type
      changes.type = { from: current.type ?? "blank", to: event.type }
    }
    if (
      event.place &&
      (!current.place || metresBetween(current.place, event.place) > 150)
    ) {
      set.place = event.place
      changes.place = {
        from: current.place?.address ?? current.place?.name ?? "blank",
        to: event.place.address,
      }
    }
    if (event.addressHidden && current.place) {
      flags.push({
        kind: "address-hidden",
        name: event.name,
        url: event.url,
        detail:
          "Luma shows the address to approved guests only, but Notion has it.",
      })
    }
    const { coverUrl } = event
    if (
      coverUrl &&
      !current.covers.some((cover) => coverKey(cover) === coverKey(coverUrl))
    ) {
      set.coverUrl = coverUrl
      changes.cover = {
        from: current.covers.length ? "older image" : "blank",
        to: coverUrl,
      }
    }
    if (
      event.price &&
      !event.foreignCurrency &&
      ((current.priceMin ?? 0) !== (event.price.min ?? 0) ||
        (current.priceMax ?? 0) !== (event.price.max ?? 0))
    ) {
      set.price = event.price
      changes.price = {
        from: priceLabel(current.priceMin, current.priceMax),
        to: priceLabel(event.price.min, event.price.max),
      }
    }
    // Notion often lists more hosts than Luma, so only ever add.
    const added = event.hosts
      .map((host) => resolveHost(host, event))
      .filter((id) => !current.hostIds.includes(id))
    if (added.length) {
      set.hostIds = [...new Set([...current.hostIds, ...added])]
      changes.hosts = {
        from: current.hostIds.map((id) => hostNames.get(id)).join(", "),
        to: set.hostIds.map((id) => hostNames.get(id)).join(", "),
      }
    }
    if (Object.keys(set).length) {
      updates.push({
        pageId: current.pageId,
        name: current.name,
        url: event.url,
        set,
        changes,
      })
    } else unchanged += 1
  }

  for (const event of luma) {
    const current = findMatch(event)
    if (current) matched.add(current.pageId)
    // Multi-day events that began earlier stay on Luma's upcoming list.
    if (dayOf(event.startsAt) < today && !(current && upcoming(current))) {
      continue
    }
    const slug = lumaSlug(event.url)
    if (!current && options.hold?.has(slug ?? event.lumaId)) {
      flags.push({
        kind: "held-back",
        name: event.name,
        url: event.url,
        detail: "Not added until someone decides.",
      })
      continue
    }
    // The site shows a blank price as Free, so an unknown one needs a person.
    const priceKnown = event.price !== undefined && !event.foreignCurrency
    if (!priceKnown && !current) {
      flags.push({
        kind: "price-unknown",
        name: event.name,
        url: event.url,
        detail:
          "No CAD price on Luma. The site will say Free until someone sets it.",
      })
    }
    if (current) {
      compare(current, event)
      continue
    }
    const draft = drafts[slug ?? event.lumaId]
    creates.push({
      lumaId: event.lumaId,
      url: event.url,
      fields: {
        name: event.name,
        when: { start: event.startsAt, end: event.endsAt },
        type: event.type,
        place: event.place,
        coverUrl: event.coverUrl,
        price:
          event.price && !event.foreignCurrency
            ? event.price
            : { min: null, max: null },
        hostIds: [
          ...new Set(event.hosts.map((host) => resolveHost(host, event))),
        ],
      },
      seriesId: seriesByKey.get(seriesKey(event.name)) ?? null,
      description: draft?.description ?? "",
      categories: draft?.categories ?? [],
      drafted: Boolean(draft),
    })
  }

  for (const event of notionEvents) {
    if (!upcoming(event) || matched.has(event.pageId)) continue
    const slug = lumaSlug(event.url)
    const found = slug ? offCalendar.get(slug) : undefined
    const flag = (kind: Flag["kind"], detail: string) =>
      flags.push({ kind, name: event.name, url: event.url ?? "", detail })
    if (found === null) {
      flag("link-gone", "The Luma page no longer exists. Cancelled or moved?")
    } else if (found?.isPrivate) {
      flag("private-on-luma", "Private on Luma, but public on our site.")
    } else {
      flag("not-on-calendar", "Not in the Luma calendar's upcoming list.")
    }
    // Details of a private event must not reach the public calendar.
    if (found && !found.isPrivate) compare(event, found)
  }

  return {
    unchanged,
    updates,
    creates,
    newHosts: [...newHosts.values()],
    flags,
  }
}
