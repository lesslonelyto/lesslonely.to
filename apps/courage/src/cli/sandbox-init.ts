/**
 * Creates two private mirror databases inside a user-shared Notion parent page (`Courage Sandbox`):
 *   1. `Sandbox — Feature Requests Kanban` (mirror of LessLonely.TO Roadmap + Ready for Courage / PR URL / Preview URL)
 *   2. `Sandbox — Get Involved Submissions` (mirror of Get Involved Form Submissions with 2 fake Pending entries)
 *
 * Usage: bun run sandbox:init <parentPageId>
 */
const apiKey = process.env.NOTION_API_KEY?.trim()
if (!apiKey) {
  console.error("Set NOTION_API_KEY in .env.local first.")
  process.exit(1)
}

const rawParent = process.argv[2]?.trim()
if (!rawParent) {
  console.error("Usage: bun run sandbox:init <notionParentPageId>")
  process.exit(1)
}

function normalizeUuid(raw: string): string {
  const clean = raw.replace(/-/g, "").trim()
  const match = /([0-9a-f]{32})$/i.exec(clean)
  if (!match) throw new Error(`Invalid Notion UUID: ${raw}`)
  const h = match[1]!.toLowerCase()
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const parentPageId = normalizeUuid(rawParent)
const headers = {
  Authorization: `Bearer ${apiKey}`,
  "Notion-Version": "2026-12-01",
  "Content-Type": "application/json",
}

async function notion<T>(
  path: string,
  method: "GET" | "POST",
  body?: unknown
): Promise<T> {
  const res = await fetch(`https://api.notion.com${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    throw new Error(
      `Notion ${method} ${path} failed (${res.status}): ${(await res.text()).slice(0, 300)}`
    )
  }
  return (await res.json()) as T
}

// Verify parent page is accessible before creating anything
const parentPage = await notion<{ id: string; url?: string }>(
  `/v1/pages/${parentPageId}`,
  "GET"
)
console.log("Parent page verified:", parentPage.id, parentPage.url ?? "")

// 1. Create Sandbox Feature Requests Kanban
const kanbanDb = await notion<{
  id: string
  data_sources?: Array<{ id: string; name?: string }>
}>("/v1/databases", "POST", {
  parent: { type: "page_id", page_id: parentPageId },
  title: [
    { type: "text", text: { content: "Sandbox — Feature Requests Kanban" } },
  ],
  initial_data_source: {
    properties: {
      "Project name": { title: {} },
      Status: {
        select: {
          options: [
            { name: "Backlog", color: "gray" },
            { name: "Planned", color: "blue" },
            { name: "Ready for Courage", color: "purple" },
            { name: "In progress", color: "yellow" },
            { name: "Completed", color: "green" },
            { name: "Cancelled", color: "red" },
            { name: "On Hold", color: "orange" },
          ],
        },
      },
      "Project description": { rich_text: {} },
      "PR URL": { url: {} },
      "Preview URL": { url: {} },
      Priority: {
        select: {
          options: [
            { name: "Low", color: "gray" },
            { name: "Medium", color: "yellow" },
            { name: "High", color: "red" },
          ],
        },
      },
    },
  },
})

const kanbanDsId = kanbanDb.data_sources?.[0]?.id ?? kanbanDb.id
await notion("/v1/pages", "POST", {
  parent: { type: "data_source_id", data_source_id: kanbanDsId },
  properties: {
    "Project name": {
      title: [
        {
          text: {
            content: "[Sandbox] Add keyboard shortcut to close event modal",
          },
        },
      ],
    },
    Status: { select: { name: "Backlog" } },
    "Project description": {
      rich_text: [
        {
          text: {
            content:
              "Pressing Escape on the event map modal should close it cleanly.",
          },
        },
      ],
    },
    Priority: { select: { name: "Medium" } },
  },
})

// 2. Create Sandbox Get Involved Form Submissions
const vcDb = await notion<{
  id: string
  data_sources?: Array<{ id: string; name?: string }>
}>("/v1/databases", "POST", {
  parent: { type: "page_id", page_id: parentPageId },
  title: [
    { type: "text", text: { content: "Sandbox — Get Involved Submissions" } },
  ],
  initial_data_source: {
    properties: {
      "Respondent Name": { title: {} },
      Status: {
        select: {
          options: [
            { name: "Pending", color: "yellow" },
            { name: "Vibe Passed", color: "green" },
            { name: "Vibe Failed", color: "red" },
          ],
        },
      },
      "Type of Involvement": {
        multi_select: {
          options: [
            { name: "Become an organizer of a new gathering", color: "purple" },
            {
              name: "Have my existing gathering listed in the calendar",
              color: "blue",
            },
            {
              name: "Step up as a supporter of new or existing gatherings",
              color: "green",
            },
          ],
        },
      },
      "Name of Gathering": { rich_text: {} },
      URL: { url: {} },
      Contact: { rich_text: {} },
      "Contact Email": { email: {} },
      "Contact Phone": { phone_number: {} },
    },
  },
})

const vcDsId = vcDb.data_sources?.[0]?.id ?? vcDb.id
await notion("/v1/pages", "POST", {
  parent: { type: "data_source_id", data_source_id: vcDsId },
  properties: {
    "Respondent Name": {
      title: [{ text: { content: "[Sandbox Test] Jordan Lee" } }],
    },
    Status: { select: { name: "Pending" } },
    "Type of Involvement": {
      multi_select: [{ name: "Become an organizer of a new gathering" }],
    },
    "Name of Gathering": {
      rich_text: [{ text: { content: "High Park Cozy Sketch & Walk" } }],
    },
    URL: { url: "https://example.com/sketch-walk" },
    "Contact Email": { email: "jordan.sandbox@example.com" },
  },
})
await notion("/v1/pages", "POST", {
  parent: { type: "data_source_id", data_source_id: vcDsId },
  properties: {
    "Respondent Name": {
      title: [{ text: { content: "[Sandbox Test] Alex Rivera" } }],
    },
    Status: { select: { name: "Pending" } },
    "Type of Involvement": {
      multi_select: [
        { name: "Have my existing gathering listed in the calendar" },
        { name: "Step up as a supporter of new or existing gatherings" },
      ],
    },
    "Name of Gathering": {
      rich_text: [{ text: { content: "Trinity Bellwoods Winter Book Swap" } }],
    },
    URL: { url: "https://example.com/book-swap" },
    "Contact Email": { email: "alex.sandbox@example.com" },
  },
})

console.log("\n✅ Private Notion Sandbox created!")
console.log(
  JSON.stringify(
    {
      parentPageId,
      sandboxKanban: { databaseId: kanbanDb.id, dataSourceId: kanbanDsId },
      sandboxVibeChecks: { databaseId: vcDb.id, dataSourceId: vcDsId },
    },
    null,
    2
  )
)

export {}
