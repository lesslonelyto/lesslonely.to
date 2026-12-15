import assert from "node:assert/strict"
import test from "node:test"
import { NOTION_SOURCES } from "./contract.ts"
import { checkNotionSchemas } from "./schema-check.ts"
import {
  assertLocalDatabaseUrl,
  captureNotionSnapshot,
  createSnapshotFetch,
} from "./snapshot.ts"
import { syncNotion } from "./sync.ts"

const prop = (id: string, type: string, value: unknown) => ({
  id,
  type,
  [type]: value,
  ...(type === "relation" ? { has_more: false } : {}),
})

test("assertLocalDatabaseUrl allows localhost and blocks remote databases unless opted in", () => {
  assert.doesNotThrow(() =>
    assertLocalDatabaseUrl(
      "postgresql://lesslonely:lesslonely@127.0.0.1:54329/lesslonely"
    )
  )
  assert.throws(
    () =>
      assertLocalDatabaseUrl(
        "postgresql://user:pass@ep-prod.us-east-2.aws.neon.tech/neondb"
      ),
    /Refusing to run notion:bootstrap against non-local database host/
  )
  assert.doesNotThrow(() =>
    assertLocalDatabaseUrl(
      "postgresql://user:pass@ep-staging.us-east-2.aws.neon.tech/neondb",
      { allowRemote: true }
    )
  )
})

test("captureNotionSnapshot strips unmapped private columns and replays cleanly through syncNotion", async (t) => {
  const hostId = "e9c8a22e-dc32-4ac0-bdf2-e61ee703cab9"
  const eventId = "a4c8a22e-dc32-4ac0-bdf2-e61ee703cab9"

  const hostProps = {
    Name: prop("title", "title", [{ plain_text: "Community Host" }]),
    Type: prop("dtLH", "select", { name: "Community Group" }),
    Description: prop("M%5Eyd", "rich_text", [{ plain_text: "Winter walks" }]),
    Instagram: prop("axg%3E", "url", null),
    Luma: prop("%3D%3Bj%3F", "url", "https://lu.ma/host"),
    Website: prop("cRJ%40", "url", "https://example.com"),
    Picture: prop("skill_files", "files", []),
  }
  const eventProps = {
    Name: prop("title", "title", [{ plain_text: "Winter Lantern Walk" }]),
    Description: prop("skill_description", "rich_text", [
      { plain_text: "Bring a warm drink." },
    ]),
    When: prop("%3Cz%3BK", "date", {
      start: "2027-01-15",
      end: null,
      time_zone: null,
    }),
    Series: prop("Fo%7C~", "relation", []),
    Hosts: prop("LjUn", "relation", [{ id: hostId }]),
    Categories: prop("%5BtHE", "multi_select", [{ id: "cat-1" }]),
    Type: prop("%5EKJh", "select", { name: "Walk" }),
    Cover: prop("MxV%3B", "files", []),
    URL: prop("bCkJ", "url", "https://lu.ma/lantern-walk"),
    Place: prop("fzXy", "place", { name: "High Park" }),
    PriceMax: prop("kekP", "number", null),
    PriceMin: prop("qOEM", "number", null),
  }

  const fakeNotionFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString())
    if (
      url.pathname === `/v1/data_sources/${NOTION_SOURCES.events.sourceId}` &&
      init?.method === "GET"
    ) {
      return Response.json({
        object: "data_source",
        properties: {
          ...eventProps,
          Categories: prop("%5BtHE", "multi_select", {
            options: [{ id: "cat-1", name: "Outdoors", color: "green" }],
          }),
          "Private Organizer Phone": prop("priv_phone", "rich_text", []),
        },
      })
    }
    if (
      url.pathname === `/v1/data_sources/${NOTION_SOURCES.series.sourceId}` &&
      init?.method === "GET"
    ) {
      return Response.json({
        object: "data_source",
        properties: {
          Name: prop("title", "title", []),
          Hosts: prop("le%3C%7B", "relation", []),
        },
      })
    }
    if (
      url.pathname === `/v1/data_sources/${NOTION_SOURCES.hosts.sourceId}` &&
      init?.method === "GET"
    ) {
      return Response.json({
        object: "data_source",
        properties: {
          ...hostProps,
          "Internal Email": prop("priv_email", "email", []),
        },
      })
    }
    if (
      url.pathname ===
      `/v1/data_sources/${NOTION_SOURCES.events.sourceId}/query`
    ) {
      return Response.json({
        object: "list",
        results: [
          {
            object: "page",
            id: eventId,
            is_archived: false,
            in_trash: false,
            last_edited_time: "2026-12-15T12:00:00.000Z",
            properties: eventProps,
          },
        ],
        has_more: false,
        next_cursor: null,
      })
    }
    if (
      url.pathname ===
      `/v1/data_sources/${NOTION_SOURCES.series.sourceId}/query`
    ) {
      return Response.json({
        object: "list",
        results: [],
        has_more: false,
        next_cursor: null,
      })
    }
    if (
      url.pathname === `/v1/data_sources/${NOTION_SOURCES.hosts.sourceId}/query`
    ) {
      return Response.json({
        object: "list",
        results: [
          {
            object: "page",
            id: hostId,
            is_archived: false,
            in_trash: false,
            last_edited_time: "2026-12-15T12:00:00.000Z",
            properties: hostProps,
          },
        ],
        has_more: false,
        next_cursor: null,
      })
    }
    return new Response("Not Found", { status: 404 })
  }

  const snapshot = await captureNotionSnapshot({
    token: "test-token",
    fetchImpl: fakeNotionFetch,
    now: () => new Date("2026-12-15T15:00:00.000Z"),
  })

  // Unmapped/private columns must never be stored in the captured snapshot.
  assert.equal(
    "Private Organizer Phone" in snapshot.sources.events.schema.properties,
    false
  )
  assert.equal(
    "Internal Email" in snapshot.sources.hosts.schema.properties,
    false
  )

  // Replaying through checkNotionSchemas passes with zero findings.
  const report = await checkNotionSchemas({
    token: "snapshot-token",
    fetchImpl: createSnapshotFetch(snapshot),
  })
  assert.equal(report.ok, true)
  assert.equal(report.breakingCount, 0)
  assert.equal(report.infoCount, 0)

  // Replaying through syncNotion runs the exact production sync pipeline.
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:54329/test"
  const upserts = { hosts: 0, events: 0, categories: 0 }
  const transaction = {
    $queryRaw: async () => [{ acquired: true }],
    host: { upsert: () => (upserts.hosts += 1), updateMany() {} },
    eventSeries: { upsert() {}, updateMany() {} },
    event: { upsert: () => (upserts.events += 1), updateMany() {} },
    eventCategory: {
      upsert: () => (upserts.categories += 1),
      deleteMany() {},
    },
  }
  const processGlobal = globalThis as typeof globalThis & {
    calendarDatabase?: unknown
  }
  processGlobal.calendarDatabase = {
    $transaction: async (run: (tx: typeof transaction) => Promise<unknown>) =>
      run(transaction),
  }
  t.after(() => delete processGlobal.calendarDatabase)

  const synced = await syncNotion({
    token: "snapshot-token",
    fetchImpl: createSnapshotFetch(snapshot),
  })
  assert.deepEqual(synced, { events: 1, series: 0, hosts: 1 })
  assert.deepEqual(upserts, { hosts: 1, events: 1, categories: 1 })
})
