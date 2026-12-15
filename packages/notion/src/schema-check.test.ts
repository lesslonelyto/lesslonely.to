import assert from "node:assert/strict"
import test from "node:test"
import { NOTION_SOURCES, type NotionSourceKey } from "./contract.ts"
import {
  checkNotionSchemas,
  formatSchemaReportMarkdown,
  validateDataSourceSchema,
} from "./schema-check.ts"

function validDataSourcePayload(sourceKey: NotionSourceKey) {
  const contract = NOTION_SOURCES[sourceKey]
  const properties: Record<string, Record<string, unknown>> = {}
  for (const [field, [id, type]] of Object.entries(contract.fields)) {
    properties[field] = {
      id,
      type,
      ...(sourceKey === "events" && field === "categories"
        ? {
            multi_select: {
              options: [
                { id: "cat-1", name: "Social", color: "blue" },
                { id: "cat-2", name: "Outdoors", color: "green" },
              ],
            },
          }
        : {}),
    }
  }
  return { object: "data_source", properties }
}

test("valid Notion schemas pass for all three sources", () => {
  for (const key of Object.keys(NOTION_SOURCES) as NotionSourceKey[]) {
    const result = validateDataSourceSchema(key, validDataSourcePayload(key))
    assert.equal(result.ok, true, `Expected ${key} to pass`)
    assert.equal(result.findings.length, 0)
    assert.equal(
      result.mappedCount,
      Object.keys(NOTION_SOURCES[key].fields).length
    )
  }
})

test("missing required property reports breaking drift", () => {
  const payload = validDataSourcePayload("events")
  delete payload.properties.priceMin

  const result = validateDataSourceSchema("events", payload)
  assert.equal(result.ok, false)
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0].severity, "breaking")
  assert.equal(result.findings[0].code, "MISSING_PROPERTY")
  assert.equal(result.findings[0].field, "priceMin")
})

test("changed property type reports breaking drift", () => {
  const payload = validDataSourcePayload("hosts")
  payload.properties.instagramUrl = {
    id: NOTION_SOURCES.hosts.fields.instagramUrl[0],
    type: "rich_text",
  }

  const result = validateDataSourceSchema("hosts", payload)
  assert.equal(result.ok, false)
  assert.equal(result.findings[0].severity, "breaking")
  assert.equal(result.findings[0].code, "PROPERTY_TYPE_CHANGED")
  assert.equal(result.findings[0].expected, "url")
  assert.equal(result.findings[0].actual, "rich_text")
})

test("extra unmapped property is informational and non-breaking", () => {
  const payload = validDataSourcePayload("series")
  payload.properties["Internal Notes"] = { id: "extra_1", type: "rich_text" }

  const result = validateDataSourceSchema("series", payload)
  assert.equal(result.ok, true)
  assert.equal(result.unmappedCount, 1)
  assert.equal(result.findings[0].severity, "info")
  assert.equal(result.findings[0].code, "UNMAPPED_PROPERTY")
})

test("unknown Notion category color produces a warning without failing ok", () => {
  const payload = validDataSourcePayload("events")
  payload.properties.categories = {
    id: NOTION_SOURCES.events.fields.categories[0],
    type: "multi_select",
    multi_select: {
      options: [{ id: "cat-x", name: "Neon", color: "ultraviolet" }],
    },
  }

  const result = validateDataSourceSchema("events", payload)
  assert.equal(result.ok, true)
  assert.equal(result.findings[0].severity, "warning")
  assert.equal(result.findings[0].code, "UNKNOWN_CATEGORY_COLOR")
})

test("checkNotionSchemas aggregates all three sources even on partial failure", async () => {
  const responses = new Map<string, Response>([
    [
      `https://api.notion.com/v1/data_sources/${NOTION_SOURCES.events.sourceId}`,
      Response.json(validDataSourcePayload("events")),
    ],
    [
      `https://api.notion.com/v1/data_sources/${NOTION_SOURCES.series.sourceId}`,
      new Response("Forbidden", { status: 403 }),
    ],
    [
      `https://api.notion.com/v1/data_sources/${NOTION_SOURCES.hosts.sourceId}`,
      Response.json(validDataSourcePayload("hosts")),
    ],
  ])

  const report = await checkNotionSchemas({
    token: "test-token",
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input.toString()
      const res = responses.get(url)
      assert(res, `Unexpected fetch URL: ${url}`)
      return res
    },
    now: () => new Date("2026-12-15T12:00:00.000Z"),
  })

  assert.equal(report.ok, false)
  assert.equal(report.sources.length, 3)
  assert.equal(report.breakingCount, 1)
  assert.equal(report.sources[0].ok, true)
  assert.equal(report.sources[1].ok, false)
  assert.equal(report.sources[1].findings[0].code, "FETCH_FAILED")
  assert.equal(report.sources[2].ok, true)

  const md = formatSchemaReportMarkdown(report)
  assert.match(md, /FAIL \(breaking schema drift detected\)/)
  assert.match(md, /HTTP 403/)
})
