import assert from "node:assert/strict"
import test from "node:test"
import { NOTION_SOURCES } from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import {
  LumaRateLimitError,
  fetchCalendarEntries,
  fetchEventDetails,
  pullLuma,
  type LumaEntry,
  type LumaEventDetails,
} from "./client.ts"
import {
  addDuration,
  descriptionText,
  normalizeEntry,
  ticketPrice,
  type LumaEvent,
} from "./normalize.ts"
import {
  lumaSlug,
  planChanges,
  readProperty,
  seriesKey,
  snapshotPages,
} from "./plan.ts"
import { applyPlanToSnapshot } from "./preview.ts"

const now = new Date("2026-12-21T17:00:00.000Z")
const { events, series, hosts } = NOTION_SOURCES
const ids = {
  event: "a4c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
  host: "e9c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
  series: "b9c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
}
const place = { name: "Cafe", address: "1 Queen St", lat: 43.65, lon: -79.38 }

function snapshotWith(
  overrides: Partial<Record<keyof typeof events.fields, unknown>> = {}
): NotionSnapshot {
  const page = (
    id: string,
    fields: Record<string, readonly [string, string]>,
    values: Record<string, unknown>
  ) => ({
    object: "page",
    id,
    is_archived: false,
    in_trash: false,
    last_edited_time: "2026-12-15T21:08:00.000Z",
    properties: Object.fromEntries(
      Object.entries(fields).map(([key, [fieldId, type]]) => [
        key,
        { id: fieldId, type, [type]: values[key] ?? null, has_more: false },
      ])
    ),
  })
  const source = (
    contract: {
      sourceId: string
      fields: Record<string, readonly [string, string]>
    },
    results: unknown[],
    options: Record<string, string[]> = {}
  ) => ({
    sourceId: contract.sourceId,
    schema: {
      object: "data_source" as const,
      properties: Object.fromEntries(
        Object.entries(contract.fields).map(([key, [id, type]]) => [
          key,
          {
            id,
            type,
            [type]: {
              options: (options[key] ?? []).map((name) => ({
                id: name,
                name,
                color: "blue",
              })),
            },
          },
        ])
      ),
    },
    pages: [{ object: "list", results, has_more: false, next_cursor: null }],
  })
  return {
    version: 1,
    capturedAt: now.toISOString(),
    apiVersion: "2026-12-01",
    sources: {
      events: source(
        events,
        [
          page(ids.event, events.fields, {
            name: [{ plain_text: "Winter Walk #1" }],
            description: [{ plain_text: "Written by a person." }],
            when: {
              start: "2026-12-26T18:00:00.000+00:00",
              end: "2026-12-26T20:00:00.000+00:00",
            },
            series: [{ id: ids.series }],
            hosts: [{ id: ids.host }],
            categories: [{ id: "Walks", name: "Walks" }],
            type: { name: "In-Person" },
            coverImages: [
              { type: "external", external: { url: "https://x.test/a.png" } },
            ],
            url: "https://luma.com/walk1?utm=1",
            place,
            ...overrides,
          }),
        ],
        { type: ["In-Person", "Virtual"], categories: ["Walks"] }
      ),
      series: source(series, [
        page(ids.series, series.fields, {
          name: [{ plain_text: "Winter Walk" }],
          hosts: [],
        }),
      ]),
      hosts: source(hosts, [
        page(ids.host, hosts.fields, {
          name: [{ plain_text: "The Can’t Social" }],
          description: [],
          displayPictures: [],
          instagramUrl: "https://www.instagram.com/cantsocial/",
        }),
      ]),
    },
  }
}

const lumaEvent = (overrides: Partial<LumaEvent> = {}): LumaEvent => ({
  lumaId: "evt-1",
  url: "https://luma.com/walk1",
  name: "Winter Walk #1",
  startsAt: "2026-12-26T18:00:00.000Z",
  endsAt: "2026-12-26T20:00:00.000Z",
  type: "In-Person",
  place,
  addressHidden: false,
  coverUrl: "https://y.test/resized/a.png?v=2",
  price: { min: null, max: null },
  foreignCurrency: false,
  soldOut: false,
  isPrivate: false,
  description: "",
  hosts: [
    {
      lumaId: "usr-1",
      name: "The Can't Social",
      bio: "",
      instagramUrl: null,
      websiteUrl: null,
      avatarUrl: null,
    },
  ],
  ...overrides,
})

const plan = (
  luma: LumaEvent[],
  snapshot = snapshotWith(),
  offCalendar = new Map<string, LumaEvent | null>()
) =>
  planChanges({
    snapshot,
    luma,
    offCalendar,
    drafts: { new1: { description: "A draft.", categories: ["Walks"] } },
    newHostId: (host) => `new-${host.name}`,
    now,
  })

const ticket = (
  type: string,
  cents: number | null = null,
  extra: Partial<LumaEventDetails["ticket_types"][number]> = {}
) => ({ type, cents, currency: cents === null ? null : "cad", ...extra })

test("prices: optional contributions stay free, real tickets do not", () => {
  const free = { min: null, max: null }
  assert.deepEqual(ticketPrice([ticket("free")]).price, free)
  assert.deepEqual(
    ticketPrice([
      ticket("free"),
      ticket("fiat-price", 1500, { is_flexible: true }),
    ]).price,
    free
  )
  assert.deepEqual(ticketPrice([ticket("fiat-price", 2000)]).price, {
    min: 20,
    max: 20,
  })
  assert.deepEqual(
    ticketPrice([ticket("free"), ticket("fiat-price", 1250)]).price,
    { min: 0, max: 12.5 }
  )
  assert.deepEqual(
    ticketPrice([
      ticket("free", null, { is_hidden: true }),
      ticket("fiat-price", 1000),
    ]).price,
    { min: 10, max: 10 }
  )
  assert.equal(ticketPrice([]).price, undefined)
  assert.equal(
    ticketPrice([ticket("fiat-price", 1000, { currency: "usd" })])
      .foreignCurrency,
    true
  )
})

test("hidden addresses never leave normalization, even as an approximate point", () => {
  const entry: LumaEntry = {
    api_id: "evt-2",
    platform: "luma",
    event: {
      name: "Secret\u200b dinner",
      url: "secret",
      start_at: "2026-12-28T18:00:00.000Z",
      location_type: "offline",
      visibility: "public",
      geo_address_visibility: "guests-only",
      geo_address_info: { mode: "obfuscated", sublocality: "Midtown Toronto" },
      coordinate: { latitude: 43.67, longitude: -79.41 },
    },
  }
  const event = normalizeEntry(entry, null)
  assert.equal(event.place, null)
  assert.equal(event.addressHidden, true)
  assert.equal(event.name, "Secret dinner")
  assert.equal(event.price, undefined)
  assert.equal(
    normalizeEntry({ ...entry, tags: [{ name: "Free" }] }, null).price?.max,
    null
  )
})

test("helpers read durations, descriptions, links and series names", () => {
  const start = "2026-12-26T17:00:00.000Z"
  assert.equal(addDuration(start, "P0Y0M0DT4H0M0S"), "2026-12-26T21:00:00.000Z")
  assert.equal(addDuration(start, "P1M"), null)
  assert.equal(
    descriptionText({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "One" }] },
        { type: "paragraph" },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Two" },
            { type: "hard_break" },
            { type: "text", text: "Three" },
          ],
        },
      ],
    }),
    "One\nTwo\nThree"
  )
  assert.equal(lumaSlug("https://lu.ma/abc?x=1"), "abc")
  assert.equal(lumaSlug("https://luma.com.example.org/abc"), null)
  assert.equal(
    seriesKey("Social Reading Night #41"),
    seriesKey("Social Reading Night #42 + Book Swap")
  )
})

test("a matching event needs no change", () => {
  const result = plan([lumaEvent()])
  assert.equal(result.unchanged, 1)
  assert.deepEqual([result.updates, result.creates, result.flags], [[], [], []])
})

test("facts are updated while the written description and categories are kept", () => {
  const snapshot = snapshotWith()
  const moved = { ...place, address: "2 King St", lat: 43.7 }
  const result = plan(
    [
      lumaEvent({
        name: "Winter Walk #1: moved!",
        startsAt: "2026-12-26T18:10:00.000Z",
        place: moved,
        price: { min: 5, max: 5 },
      }),
    ],
    snapshot
  )
  assert.deepEqual(Object.keys(result.updates[0].changes), [
    "name",
    "when",
    "place",
    "price",
  ])
  const after = applyPlanToSnapshot(snapshot, result, () => "unused", now)
  const [page] = snapshotPages(after, "events")
  assert.deepEqual(readProperty(page, events.fields.place), moved)
  assert.equal(readProperty(page, events.fields.priceMax), 5)
  assert.deepEqual(
    [events.fields.description, events.fields.categories].map((field) =>
      readProperty(page, field)
    ),
    [[{ plain_text: "Written by a person." }], [{ id: "Walks", name: "Walks" }]]
  )
  assert.deepEqual(snapshot, snapshotWith(), "the original is not modified")
})

test("new events join a known series, reuse known hosts and use the draft", () => {
  const snapshot = snapshotWith()
  const [host] = lumaEvent().hosts
  const result = plan(
    [
      lumaEvent(),
      lumaEvent({
        lumaId: "evt-new",
        url: "https://luma.com/new1",
        name: "Winter Walk #2",
        startsAt: "2027-01-02T18:00:00.000Z",
        endsAt: null,
        hosts: [host, { ...host, name: "Someone New", lumaId: "usr-2" }],
      }),
    ],
    snapshot
  )
  const [created] = result.creates
  assert.equal(created.seriesId, ids.series)
  assert.deepEqual(created.fields.hostIds, [ids.host, "new-Someone New"])
  assert.deepEqual(
    result.flags.map((flag) => flag.kind),
    ["new-host"]
  )
  const after = applyPlanToSnapshot(snapshot, result, () => "new-page", now)
  const page = snapshotPages(after, "events").find(
    ({ id }) => id === "new-page"
  )
  assert(page)
  assert.deepEqual(
    readProperty<{ name: string }[]>(page, events.fields.categories).map(
      ({ name }) => name
    ),
    ["Walks"]
  )
  assert.equal(snapshotPages(after, "hosts").length, 2)
})

test("a longer version of a known host name is not duplicated", () => {
  const [host] = lumaEvent().hosts
  const result = plan([
    lumaEvent({ hosts: [{ ...host, name: "The Can't Social Events" }] }),
  ])
  assert.deepEqual(result.newHosts, [])
  assert.deepEqual(
    result.flags.map((flag) => flag.kind),
    ["host-maybe-same"]
  )
})

test("events that vanish or go private are flagged and otherwise left alone", () => {
  const kinds = (found: LumaEvent | null) => {
    const result = plan([], snapshotWith(), new Map([["walk1", found]]))
    assert.deepEqual(result.updates, [])
    return result.flags.map((flag) => flag.kind)
  }
  assert.deepEqual(kinds(null), ["link-gone"])
  assert.deepEqual(kinds(lumaEvent({ isPrivate: true, name: "Secret" })), [
    "private-on-luma",
  ])
  assert.deepEqual(kinds(lumaEvent()), ["not-on-calendar"])
})

test("a new event with no known price is flagged, since blank shows as Free", () => {
  const result = plan([
    lumaEvent(),
    lumaEvent({
      lumaId: "calev-1",
      url: "https://tickets.test/x",
      name: "Yoga",
      price: undefined,
    }),
  ])
  assert.deepEqual(
    result.flags.map((flag) => flag.kind),
    ["price-unknown"]
  )
})

test("the client pages, reports missing events, and stops on a rate limit", async () => {
  const entry = {
    api_id: "evt-1",
    platform: "luma",
    event: { name: "A", url: "a", start_at: "2026-12-26T18:00:00.000Z" },
  }
  let calls = 0
  const paged: typeof fetch = async (input) => {
    calls += 1
    const url = new URL(String(input))
    if (url.pathname === "/url") return new Response("", { status: 404 })
    return Response.json(
      url.searchParams.has("pagination_cursor")
        ? { entries: [entry], has_more: false }
        : { entries: [entry], has_more: true, next_cursor: "next" }
    )
  }
  const entries = await fetchCalendarEntries("cal", { fetchImpl: paged })
  assert.equal(entries.length, 2)
  assert.equal(await fetchEventDetails("gone", { fetchImpl: paged }), null)
  calls = 0
  const pull = await pullLuma({
    calendarId: "cal",
    extraSlugs: ["a", "b"],
    pauseMs: 0,
    fetchImpl: paged,
  })
  assert.deepEqual(pull.details, { a: null, b: null })
  assert.equal(calls, 4)

  let limited = 0
  const rateLimited: typeof fetch = async () => {
    limited += 1
    return new Response("", { status: 429 })
  }
  await assert.rejects(
    fetchCalendarEntries("cal", { fetchImpl: rateLimited }),
    LumaRateLimitError
  )
  assert.equal(limited, 1)

  const changed: typeof fetch = async () =>
    Response.json({ entries: [{ api_id: 1 }], has_more: false })
  await assert.rejects(
    fetchCalendarEntries("cal", { fetchImpl: changed }),
    /Unexpected Luma calendar page/
  )
})
