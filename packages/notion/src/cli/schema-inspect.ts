import assert from "node:assert/strict"

import {
  array,
  assert as validate,
  literal,
  record,
  string,
  type,
} from "superstruct"
import { NOTION_API_VERSION } from "../contract.ts"

import { parseSchemaTarget, usage } from "../schema-target.ts"

const databaseSchema = type({
  data_sources: array(type({ id: string(), name: string() })),
})
const sourceSchema = type({
  object: literal("data_source"),
  id: string(),
  properties: record(string(), type({ id: string(), type: string() })),
})

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === "--help") {
  console.log(usage)
  process.exit(0)
}
const target = parseSchemaTarget(args)
if (!target) {
  console.error(usage)
  process.exit(1)
}
const { NOTION_TOKEN } = process.env

assert(NOTION_TOKEN, "Set NOTION_TOKEN in .env.local.")

async function retrieve(
  collection: "databases" | "data_sources",
  id: string
): Promise<unknown> {
  assert.match(
    id,
    /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i,
    "Use a Notion ID."
  )
  const response = await fetch(
    `https://api.notion.com/v1/${collection}/${id}`,
    {
      headers: {
        Authorization: `Bearer ${NOTION_TOKEN}`,
        "Notion-Version": NOTION_API_VERSION,
      },
      signal: AbortSignal.timeout(10000),
    }
  )

  assert(
    response.ok,
    `Notion could not retrieve ${collection}/${id} (HTTP ${response.status}).`
  )
  return response.json()
}

let dataSourceId = target.id
if (target.collection === "databases") {
  const database = await retrieve("databases", target.id)
  validate(database, databaseSchema)
  if (database.data_sources.length !== 1) {
    console.table(database.data_sources, ["name", "id"])
    throw new Error("Choose a listed source with --data-source-id <id>.")
  }
  dataSourceId = database.data_sources[0].id
}

const source = await retrieve("data_sources", dataSourceId)
validate(source, sourceSchema)
console.log(`Data source ${source.id}`)
console.table(
  Object.entries(source.properties).map(([name, { id, type }]) => ({
    name,
    id,
    type,
  }))
)
