import assert from "node:assert/strict"
import {
  NOTION_API_VERSION,
  NOTION_SOURCES,
  type NotionFieldSpec,
} from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import {
  snapshotPages,
  type EventCreate,
  type EventFields,
  type SyncPlan,
} from "./plan.ts"

type Source = "events" | "hosts"
type Properties = Record<string, unknown>

export type JournalEntry = {
  at: string
  action: "create-host" | "create-event" | "update-event" | "skip"
  name: string
  pageId: string
  detail?: string
  /** What the changed properties held before, for undoing an update. */
  before?: Properties
}

const text = (value: string) =>
  value ? [{ type: "text", text: { content: value.slice(0, 2000) } }] : []
const externalFile = (name: string, url: string | null) =>
  url ? [{ name: name.slice(0, 100), type: "external", external: { url } }] : []
const relation = (ids: string[]) => ids.map((id) => ({ id }))

/** Builds Notion request bodies. Property names come from the live schema. */
export function notionProperties(snapshot: NotionSnapshot) {
  const { events, hosts } = NOTION_SOURCES
  const nameOf = (source: Source, [id]: NotionFieldSpec) => {
    const entry = Object.entries(
      snapshot.sources[source].schema.properties
    ).find(([, property]) => property.id === id)
    assert(entry, `Notion ${source} has no property ${id}.`)
    return entry[0]
  }
  const event = (set: Partial<EventFields>, title: string): Properties => {
    const { fields } = events
    const properties: Properties = {}
    const put = (field: NotionFieldSpec, value: unknown) => {
      properties[nameOf("events", field)] = { [field[1]]: value }
    }
    if (set.name !== undefined) put(fields.name, text(set.name))
    if (set.when) put(fields.when, set.when)
    if (set.type) put(fields.type, { name: set.type })
    if (set.place) put(fields.place, set.place)
    if (set.coverUrl) {
      put(fields.coverImages, externalFile(`${title} cover`, set.coverUrl))
    }
    if (set.price) {
      put(fields.priceMin, set.price.min)
      put(fields.priceMax, set.price.max)
    }
    if (set.hostIds) put(fields.hosts, relation(set.hostIds))
    return properties
  }
  const newEvent = (create: EventCreate, hostIds: string[]): Properties => {
    const { fields } = events
    const put = (field: NotionFieldSpec, value: unknown) => ({
      [nameOf("events", field)]: { [field[1]]: value },
    })
    return {
      ...event({ ...create.fields, hostIds }, create.fields.name),
      ...put(fields.url, create.url),
      ...put(fields.description, text(create.description)),
      ...(create.seriesId
        ? put(fields.series, relation([create.seriesId]))
        : {}),
      ...put(
        fields.categories,
        create.categories.map((name) => ({ name }))
      ),
    }
  }
  const newHost = (host: SyncPlan["newHosts"][number]): Properties => {
    const { fields } = hosts
    const put = (field: NotionFieldSpec, value: unknown) => ({
      [nameOf("hosts", field)]: { [field[1]]: value },
    })
    return {
      ...put(fields.name, text(host.name)),
      ...(host.bio ? put(fields.description, text(host.bio)) : {}),
      ...(host.instagramUrl ? put(fields.instagramUrl, host.instagramUrl) : {}),
      ...(host.websiteUrl ? put(fields.websiteUrl, host.websiteUrl) : {}),
      ...(host.avatarUrl
        ? put(fields.displayPictures, externalFile(host.name, host.avatarUrl))
        : {}),
    }
  }
  return { nameOf, event, newEvent, newHost }
}

/**
 * Writes an approved plan to Notion: new hosts, then new events, then updates.
 * It never deletes. An event someone edited after the snapshot is skipped, and
 * a page that already exists is reused, so an interrupted run can be repeated.
 */
export async function writePlan(options: {
  plan: SyncPlan
  snapshot: NotionSnapshot
  token: string
  record: (entry: JournalEntry) => void
  fetchImpl?: typeof fetch
  pauseMs?: number
}) {
  const { plan, snapshot, token, record } = options
  const { fetchImpl = globalThis.fetch, pauseMs = 400 } = options
  const build = notionProperties(snapshot)
  const { events, hosts } = NOTION_SOURCES

  const request = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
    retries = 3
  ): Promise<Record<string, unknown>> => {
    await new Promise((resolve) => setTimeout(resolve, pauseMs))
    const response = await fetchImpl(`https://api.notion.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_API_VERSION,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    })
    // Only a 429 is safe to repeat: Notion did not act on the request.
    if (response.status === 429 && retries > 0) {
      const wait = Number(response.headers.get("Retry-After")) || 1
      await new Promise((resolve) => setTimeout(resolve, wait * 1000))
      return request(method, path, body, retries - 1)
    }
    if (!response.ok) {
      const message = (await response.text()).slice(0, 400)
      throw new Error(`Notion ${method} ${path}: ${response.status} ${message}`)
    }
    return (await response.json()) as Record<string, unknown>
  }

  const findExisting = async (
    source: Source,
    field: NotionFieldSpec,
    value: string,
    onDate?: string
  ) => {
    const filters = [
      { property: build.nameOf(source, field), [field[1]]: { equals: value } },
      ...(onDate
        ? [
            {
              property: build.nameOf("events", events.fields.when),
              date: { equals: onDate },
            },
          ]
        : []),
    ]
    const found = (await request(
      "POST",
      `data_sources/${NOTION_SOURCES[source].sourceId}/query`,
      { page_size: 1, filter: { and: filters } }
    )) as { results: { id: string }[] }
    return found.results[0]?.id
  }
  const create = async (source: Source, properties: Properties) => {
    const page = await request("POST", "pages", {
      parent: {
        type: "data_source_id",
        data_source_id: NOTION_SOURCES[source].sourceId,
      },
      properties,
    })
    return String(page.id)
  }
  const at = () => new Date().toISOString()

  const hostPageIds = new Map<string, string>()
  const realHosts = (ids: string[]) =>
    ids.map((id) => hostPageIds.get(id) ?? id)
  for (const host of plan.newHosts) {
    const existing = await findExisting("hosts", hosts.fields.name, host.name)
    const pageId = existing ?? (await create("hosts", build.newHost(host)))
    hostPageIds.set(host.id, pageId)
    record({
      at: at(),
      action: existing ? "skip" : "create-host",
      name: host.name,
      pageId,
      ...(existing ? { detail: "already in Notion" } : {}),
    })
  }

  for (const event of plan.creates) {
    const { name, when, hostIds } = event.fields
    const existing = await findExisting(
      "events",
      events.fields.url,
      event.url,
      when.start
    )
    const pageId =
      existing ??
      (await create("events", build.newEvent(event, realHosts(hostIds))))
    record({
      at: at(),
      action: existing ? "skip" : "create-event",
      name,
      pageId,
      ...(existing ? { detail: "already in Notion" } : {}),
    })
  }

  const snapshotById = new Map(
    snapshotPages(snapshot, "events").map((page) => [page.id, page])
  )
  for (const update of plan.updates) {
    const { pageId, name, set } = update
    const saved = snapshotById.get(pageId) as
      { last_edited_time?: string } | undefined
    const live = await request("GET", `pages/${pageId}`)
    if (
      !saved ||
      live.last_edited_time !== saved.last_edited_time ||
      live.in_trash
    ) {
      record({
        at: at(),
        action: "skip",
        name,
        pageId,
        detail: "edited in Notion since the backup",
      })
      continue
    }
    const properties = build.event(
      { ...set, ...(set.hostIds ? { hostIds: realHosts(set.hostIds) } : {}) },
      name
    )
    const current = live.properties as Properties
    const before = Object.fromEntries(
      Object.keys(properties).map((key) => [key, current[key]])
    )
    // Recorded first, so the old values survive a crash during the write.
    record({ at: at(), action: "update-event", name, pageId, before })
    await request("PATCH", `pages/${pageId}`, { properties })
  }
}
