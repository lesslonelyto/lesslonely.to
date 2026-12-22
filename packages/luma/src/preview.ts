import assert from "node:assert/strict"
import {
  NOTION_SOURCES,
  type NotionFieldSpec,
} from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import {
  snapshotPages,
  type EventFields,
  type NotionPage,
  type SyncPlan,
} from "./plan.ts"

type Option = { id: string; name: string; color: string }

const text = (value: string) =>
  value ? [{ type: "text", text: { content: value }, plain_text: value }] : []
const externalFile = (url: string | null) =>
  url ? [{ name: "cover", type: "external", external: { url } }] : []
const relation = (ids: string[]) => ids.map((id) => ({ id }))

/**
 * Applies a plan to a copy of a Notion snapshot, so the real importer and site
 * can show the result locally before anything is written to Notion.
 */
export function applyPlanToSnapshot(
  original: NotionSnapshot,
  plan: SyncPlan,
  newPageId: (lumaId: string) => string,
  now = new Date()
): NotionSnapshot {
  const snapshot = structuredClone(original)
  const { events, hosts } = NOTION_SOURCES
  const option = (
    source: "events" | "hosts",
    [id, type]: NotionFieldSpec,
    name: string
  ) => {
    const property = Object.values(
      snapshot.sources[source].schema.properties
    ).find((candidate) => candidate.id === id)
    const { options } = property?.[type] as { options: Option[] }
    const match = options.find((candidate) => candidate.name === name)
    assert(match, `Notion has no "${name}" option.`)
    return match
  }
  const write = (
    page: NotionPage,
    [id, type]: NotionFieldSpec,
    value: unknown
  ) => {
    const entry = Object.entries(page.properties).find(
      ([, property]) => property.id === id
    )
    page.properties[entry?.[0] ?? id] = {
      id,
      type,
      [type]: value,
      ...(type === "relation" ? { has_more: false } : {}),
    }
    Object.assign(page, { last_edited_time: now.toISOString() })
  }
  const writeFields = (page: NotionPage, set: Partial<EventFields>) => {
    const { fields } = events
    if (set.name !== undefined) write(page, fields.name, text(set.name))
    if (set.when) write(page, fields.when, { ...set.when, time_zone: null })
    if (set.type !== undefined) {
      write(
        page,
        fields.type,
        set.type ? option("events", fields.type, set.type) : null
      )
    }
    if (set.place !== undefined) write(page, fields.place, set.place)
    if (set.coverUrl !== undefined) {
      write(page, fields.coverImages, externalFile(set.coverUrl))
    }
    if (set.price) {
      write(page, fields.priceMin, set.price.min)
      write(page, fields.priceMax, set.price.max)
    }
    if (set.hostIds) write(page, fields.hosts, relation(set.hostIds))
  }
  const addPage = (source: "events" | "hosts", id: string) => {
    const page = {
      object: "page",
      id,
      is_archived: false,
      in_trash: false,
      last_edited_time: now.toISOString(),
      properties: {},
    }
    const [first] = snapshot.sources[source].pages as { results: unknown[] }[]
    first.results.push(page)
    return page as NotionPage
  }

  const pages = new Map(
    snapshotPages(snapshot, "events").map((page) => [page.id, page])
  )
  for (const update of plan.updates) {
    const page = pages.get(update.pageId)
    assert(page, `Snapshot has no event ${update.pageId}.`)
    writeFields(page, update.set)
  }
  for (const host of plan.newHosts) {
    const page = addPage("hosts", host.id)
    write(page, hosts.fields.name, text(host.name))
    write(page, hosts.fields.type, null)
    write(page, hosts.fields.description, text(host.bio))
    write(page, hosts.fields.instagramUrl, host.instagramUrl)
    write(page, hosts.fields.lumaCalendarUrl, null)
    write(page, hosts.fields.websiteUrl, host.websiteUrl)
    write(page, hosts.fields.displayPictures, externalFile(host.avatarUrl))
  }
  for (const create of plan.creates) {
    const page = addPage("events", newPageId(create.lumaId))
    writeFields(page, create.fields)
    write(page, events.fields.url, create.url)
    write(page, events.fields.description, text(create.description))
    write(
      page,
      events.fields.series,
      relation(create.seriesId ? [create.seriesId] : [])
    )
    write(
      page,
      events.fields.categories,
      create.categories.map((name) =>
        option("events", events.fields.categories, name)
      )
    )
  }
  return snapshot
}
