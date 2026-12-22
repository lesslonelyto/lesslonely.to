import assert from "node:assert/strict"
import { test } from "node:test"
import { NOTION_SOURCES, GET_INVOLVED_FORM_SUBMISSIONS } from "./contract.ts"
import { parseSchemaTarget } from "./schema-target.ts"

test("inspection resolves calendar and submission sources separately", () => {
  for (const [key, source] of Object.entries(NOTION_SOURCES)) {
    assert.deepEqual(parseSchemaTarget([key]), {
      collection: "data_sources",
      id: source.sourceId,
    })
  }
  assert.deepEqual(parseSchemaTarget(["get_involved_form_submissions"]), {
    collection: "data_sources",
    id: GET_INVOLVED_FORM_SUBMISSIONS.sourceId,
  })
  assert.equal(
    Object.hasOwn(NOTION_SOURCES, "get_involved_form_submissions"),
    false
  )
})
test("inspection accepts one explicit ID or source, never workflow aliases", () => {
  const id = NOTION_SOURCES.events.sourceId
  assert.deepEqual(parseSchemaTarget(["--data-source-id", id]), {
    collection: "data_sources",
    id,
  })
  assert.deepEqual(parseSchemaTarget(["--database-id", id]), {
    collection: "databases",
    id,
  })
  for (const args of [
    [],
    ["invitations"],
    ["get-involved-invitations"],
    ["constructor"],
    ["--database-id"],
    ["events", "hosts"],
    ["--database-id", id, "--data-source-id", id],
  ])
    assert.equal(parseSchemaTarget(args), null)
})
