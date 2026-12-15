import assert from "node:assert/strict"
import test from "node:test"
import { syncNotion } from "./notion-sync.ts"

const hostProperties = {
  Name: { id: "title", type: "title", title: [{ plain_text: "Host" }] },
  Type: { id: "dtLH", type: "select", select: null },
  Description: {
    id: "M%5Eyd",
    type: "rich_text",
    rich_text: [{ plain_text: "Community host" }],
  },
  Instagram: { id: "axg%3E", type: "url", url: null },
  Luma: { id: "%3D%3Bj%3F", type: "url", url: "https://luma.com/host" },
  Website: { id: "cRJ%40", type: "url", url: "https://example.com" },
  Picture: {
    id: "skill_files",
    type: "files",
    files: [
      { type: "file" },
      { type: "external", external: { url: "https://example.com/host.png" } },
    ],
  },
}

test("a malformed second Notion page prevents all database writes", async (t) => {
  process.env.NOTION_TOKEN = "test-token"
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test"

  const write = t.mock.fn()
  const model = { upsert: write, updateMany: write }
  const processGlobal = globalThis as typeof globalThis & {
    calendarDatabase?: typeof databaseMock
  }
  const transaction = {
    $queryRaw: async () => [{ acquired: true }],
    host: model,
    eventSeries: model,
    event: model,
  }
  const databaseMock = {
    $transaction: async (
      run: (client: typeof transaction) => Promise<unknown>
    ) => run(transaction),
  }
  processGlobal.calendarDatabase = databaseMock
  t.after(() => delete processGlobal.calendarDatabase)

  const properties = hostProperties
  const schema = { object: "data_source", properties }
  const firstPage = {
    object: "list",
    results: [
      {
        object: "page",
        id: "a4c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
        is_archived: false,
        in_trash: false,
        last_edited_time: "2026-12-08T12:00:00.000Z",
        properties,
      },
    ],
    next_cursor: "second-page",
    has_more: true,
  }
  const secondPage = { object: "list", results: [], next_cursor: null }
  const responses = [schema, firstPage, secondPage]
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(responses.shift())
  )

  await assert.rejects(syncNotion(), /has_more: expected boolean/)
  assert.equal(fetch.mock.callCount(), 3)
  assert.equal(
    JSON.parse(String(fetch.mock.calls[2].arguments[1]?.body)).start_cursor,
    "second-page"
  )
  assert.equal(write.mock.callCount(), 0)
})

test("sync uses category option IDs and schema colors, including unused options", async (t) => {
  process.env.NOTION_TOKEN = "test-token"
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test"

  const upsertCategory = t.mock.fn<(value: unknown) => void>()
  const upsertHost = t.mock.fn<(value: unknown) => void>()
  const upsertEvent = t.mock.fn<(value: unknown) => void>()
  const deleteCategories = t.mock.fn<(value: unknown) => void>()
  const transaction = {
    $queryRaw: async () => [{ acquired: true }],
    host: { upsert: upsertHost, updateMany() {} },
    eventSeries: { updateMany() {} },
    event: { upsert: upsertEvent, updateMany() {} },
    eventCategory: { upsert: upsertCategory, deleteMany: deleteCategories },
  }
  const databaseMock = {
    $transaction: async (
      run: (client: typeof transaction) => Promise<unknown>
    ) => run(transaction),
  }
  const processGlobal = globalThis as typeof globalThis & {
    calendarDatabase?: typeof databaseMock
  }
  processGlobal.calendarDatabase = databaseMock
  t.after(() => delete processGlobal.calendarDatabase)

  const property = (id: string, type: string, value: unknown) => ({
    id,
    type,
    [type]: value,
    ...(type === "relation" ? { has_more: false } : {}),
  })
  const schema = (properties: object) => ({ object: "data_source", properties })
  const list = (results: unknown[]) => ({
    object: "list",
    results,
    has_more: false,
    next_cursor: null,
  })
  const properties = {
    name: property("title", "title", [{ plain_text: "An event" }]),
    description: property("skill_description", "rich_text", []),
    when: property("%3Cz%3BK", "date", null),
    series: property("Fo%7C~", "relation", []),
    hosts: property("LjUn", "relation", []),
    categories: property("%5BtHE", "multi_select", [
      { id: "a", name: "Old name", color: "red" },
      { id: "b", name: "Another", color: "pink" },
    ]),
    type: property("%5EKJh", "select", null),
    coverImages: property("MxV%3B", "files", []),
    url: property("bCkJ", "url", null),
    place: property("fzXy", "place", null),
    priceMax: property("kekP", "number", null),
    priceMin: property("qOEM", "number", null),
  }
  const options = [
    { id: "a", name: "Renamed", color: "blue" },
    { id: "b", name: "Another", color: "pink" },
    { id: "c", name: "Unused", color: "green" },
  ]
  const responses = [
    schema(hostProperties),
    list([
      {
        object: "page",
        id: "e9c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
        is_archived: false,
        in_trash: false,
        last_edited_time: "2026-12-08T12:00:00.000Z",
        properties: hostProperties,
      },
    ]),
    schema({
      name: properties.name,
      hosts: property("le%3C%7B", "relation", []),
    }),
    list([]),
    schema({
      ...properties,
      categories: property("%5BtHE", "multi_select", { options }),
    }),
    list([
      {
        object: "page",
        id: "a4c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
        is_archived: false,
        in_trash: false,
        last_edited_time: "2026-12-08T12:00:00.000Z",
        properties,
      },
    ]),
  ]
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(responses.shift())
  )

  await syncNotion()
  const host = {
    notionId: "e9c8a22e-dc32-4ac0-bdf2-e61ee703cab9",
    editedAt: new Date("2026-12-08T12:00:00.000Z"),
    hasNotionPage: true,
    name: "Host",
    type: null,
    description: "Community host",
    instagramUrl: null,
    lumaCalendarUrl: "https://luma.com/host",
    websiteUrl: "https://example.com",
    displayPictureUrls: ["https://example.com/host.png"],
  }
  assert.deepEqual(upsertHost.mock.calls[0].arguments[0], {
    where: { notionId: host.notionId },
    create: host,
    update: host,
  })
  assert.deepEqual(
    upsertCategory.mock.calls.map(({ arguments: [value] }) => value),
    options.map(({ id: notionId, ...fields }) => ({
      where: { notionId },
      create: { notionId, ...fields },
      update: fields,
    }))
  )
  const [event] = upsertEvent.mock.calls[0].arguments as [
    {
      create: { categories: unknown }
      update: { categories: unknown }
    },
  ]
  const links = [{ notionId: "a" }, { notionId: "b" }]
  assert.deepEqual(event.create.categories, { connect: links })
  assert.deepEqual(event.update.categories, { set: links })
  assert.deepEqual(deleteCategories.mock.calls[0].arguments[0], {
    where: { notionId: { notIn: ["a", "b", "c"] } },
  })
})
