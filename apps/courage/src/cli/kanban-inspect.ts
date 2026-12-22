import {
  DEFAULT_FEATURE_REQUESTS_BOARD_ID,
  FeatureRequestsKanbanClient,
} from "@lesslonely/courage"

const apiKey = process.env.NOTION_API_KEY?.trim()
if (!apiKey) {
  console.error("Set NOTION_API_KEY in .env.local first.")
  process.exit(1)
}

const boardId =
  process.env.FEATURE_REQUESTS_BOARD_ID?.trim() ||
  DEFAULT_FEATURE_REQUESTS_BOARD_ID
const dataSourceId =
  process.env.FEATURE_REQUESTS_DATA_SOURCE_ID?.trim() || undefined

const client = new FeatureRequestsKanbanClient({
  apiKey,
  boardId,
  dataSourceId,
})
const schema = await client.inspectBoard(true)

console.log(`Board input ID:   ${schema.inputId}`)
console.log(`Data Source ID:   ${schema.dataSourceId}`)
console.log(
  `Title property:   ${schema.titleProperty.name} (${schema.titleProperty.id})`
)
console.log(
  `Status property:  ${
    schema.statusProperty
      ? `${schema.statusProperty.name} (${schema.statusProperty.id}, type=${schema.statusProperty.type}) -> [${schema.statusProperty.options.join(", ")}]`
      : "NONE FOUND"
  }`
)
console.log(
  `Notes property:   ${schema.notesProperty ? `${schema.notesProperty.name} (${schema.notesProperty.id})` : "none"}`
)
console.log(
  `PR URL property:  ${schema.prUrlProperty ? `${schema.prUrlProperty.name} (${schema.prUrlProperty.id})` : "none"}`
)
console.log(
  `Preview property: ${schema.previewUrlProperty ? `${schema.previewUrlProperty.name} (${schema.previewUrlProperty.id})` : "none"}`
)
console.log("\nAll properties:")
console.table(schema.allProperties)

const cards = await client.listCards({ limit: 10 })
console.log(`\nFirst ${cards.length} active cards:`)
console.table(
  cards.map((c) => ({ pageId: c.pageId, status: c.status, title: c.title }))
)
