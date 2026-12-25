import assert from "node:assert/strict"
import test from "node:test"
import { NOTION_SOURCES } from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import { writePlan, type JournalEntry } from "./notion-writer.ts"
import type { EventFields, SyncPlan } from "./plan.ts"

const schema = (source: "events" | "hosts" | "series") => ({
  sourceId: NOTION_SOURCES[source].sourceId,
  schema: {
    object: "data_source" as const,
    properties: Object.fromEntries(
      Object.entries(NOTION_SOURCES[source].fields).map(([key, [id, type]]) => [
        key,
        { id, type },
      ])
    ),
  },
  pages: [] as unknown[],
})
const edited = "2026-12-15T21:08:00.000Z"
const snapshot: NotionSnapshot = {
  version: 1,
  capturedAt: edited,
  apiVersion: "2026-12-01",
  sources: {
    events: {
      ...schema("events"),
      pages: [
        {
          results: ["same", "touched"].map((id) => ({
            id,
            last_edited_time: edited,
            properties: {},
          })),
        },
      ],
    },
    hosts: schema("hosts"),
    series: schema("series"),
  },
}
const fields: EventFields = {
  name: "New walk",
  when: { start: "2026-12-26T18:00:00.000Z", end: null },
  type: "In-Person",
  place: null,
  coverUrl: "https://x.test/a.png",
  price: { min: null, max: null },
  hostIds: ["temporary-host"],
}
const plan: SyncPlan = {
  unchanged: 0,
  flags: [],
  newHosts: [
    {
      id: "temporary-host",
      lumaId: "usr-1",
      name: "New host",
      bio: "",
      instagramUrl: null,
      websiteUrl: null,
      avatarUrl: null,
    },
  ],
  creates: [
    {
      lumaId: "evt-1",
      url: "https://luma.com/new",
      fields,
      seriesId: null,
      description: "A walk.",
      categories: ["Walks"],
      drafted: true,
    },
  ],
  updates: ["same", "touched"].map((pageId) => ({
    pageId,
    name: pageId,
    url: "",
    set: { price: { min: null, max: null } },
    changes: {},
  })),
}

async function run(options: { existing?: boolean } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const journal: JournalEntry[] = []
  let throttled = false
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace("/v1/", "")
    const method = init?.method ?? "GET"
    if (!throttled) {
      throttled = true
      return new Response("", {
        status: 429,
        headers: { "Retry-After": "0.001" },
      })
    }
    calls.push({
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    if (path.endsWith("/query")) {
      return Response.json({
        results: options.existing ? [{ id: "existing-page" }] : [],
      })
    }
    if (method === "POST") return Response.json({ id: "created-page" })
    return Response.json({
      id: path.split("/")[1],
      last_edited_time: path.endsWith("touched")
        ? "2026-12-21T22:00:00.000Z"
        : edited,
      properties: { priceMin: { number: null }, priceMax: { number: 15 } },
    })
  }
  await writePlan({
    plan,
    snapshot,
    token: "test",
    fetchImpl,
    pauseMs: 0,
    record: (entry) => journal.push(entry),
  })
  return { calls, journal }
}

test("creates hosts first, links the real page and skips edited events", async () => {
  const { calls, journal } = await run()
  assert.deepEqual(
    journal.map(({ action, name }) => [action, name]),
    [
      ["create-host", "New host"],
      ["create-event", "New walk"],
      ["update-event", "same"],
      ["skip", "touched"],
    ]
  )
  const created = calls.filter(({ path }) => path === "pages")
  assert.equal(created.length, 2)
  const { parent, properties } = created[1].body as {
    parent: unknown
    properties: Record<string, unknown>
  }
  assert.deepEqual(parent, {
    type: "data_source_id",
    data_source_id: NOTION_SOURCES.events.sourceId,
  })
  assert.deepEqual(properties.hosts, { relation: [{ id: "created-page" }] })
  assert.equal("place" in properties, false)
  assert.deepEqual(
    calls.filter(({ method }) => method === "PATCH"),
    [
      {
        method: "PATCH",
        path: "pages/same",
        body: {
          properties: {
            priceMin: { number: null },
            priceMax: { number: null },
          },
        },
      },
    ]
  )
  assert.deepEqual(journal[2].before?.priceMax, { number: 15 })
})

test("a repeated run reuses pages instead of creating duplicates", async () => {
  const { calls, journal } = await run({ existing: true })
  assert.equal(calls.filter(({ path }) => path === "pages").length, 0)
  assert.equal(journal[0].action, "skip")
  assert.equal(journal[1].pageId, "existing-page")
})
