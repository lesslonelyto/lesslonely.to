import { execFileSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { resolve } from "node:path"
import { database } from "@lesslonely/db"
import {
  checkNotionSchemas,
  formatSchemaReportMarkdown,
  formatSchemaReportText,
} from "../schema-check.ts"
import {
  assertLocalDatabaseUrl,
  createSnapshotFetch,
  type NotionSnapshot,
} from "../snapshot.ts"
import { syncNotion } from "../sync.ts"

const DEFAULT_SNAPSHOT_PATH = resolve(
  import.meta.dirname,
  "../../fixtures/snapshot.json"
)
const REPO_ROOT = resolve(import.meta.dirname, "../../../..")

function flagValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const args = new Set(process.argv.slice(2))
const allowRemote = args.has("--allow-remote")
const skipMigrate = args.has("--skip-migrate")
const strict = args.has("--strict")
const forceSnapshot = args.has("--from-snapshot")
const markdownOutPath = flagValue("--markdown-out")
const snapshotPath =
  (forceSnapshot &&
    process.argv[process.argv.indexOf("--from-snapshot") + 1] &&
    !process.argv[process.argv.indexOf("--from-snapshot") + 1].startsWith(
      "--"
    ) &&
    process.argv[process.argv.indexOf("--from-snapshot") + 1]) ||
  DEFAULT_SNAPSHOT_PATH

assertLocalDatabaseUrl(process.env.DATABASE_URL, { allowRemote })

const liveToken = process.env.NOTION_TOKEN
const useSnapshot = forceSnapshot || (!liveToken && existsSync(snapshotPath))

if (!liveToken && !useSnapshot) {
  throw new Error(
    `NOTION_TOKEN is not set and no Notion snapshot exists at ${snapshotPath}.\n` +
      `Set a read-only NOTION_TOKEN in .env.local (recommended) or capture a snapshot with: bun run notion:snapshot`
  )
}

let modeLabel: string
let token: string
let fetchImpl: typeof fetch | undefined

if (useSnapshot) {
  if (!existsSync(snapshotPath)) {
    throw new Error(`Notion snapshot file not found: ${snapshotPath}`)
  }
  const snapshot = JSON.parse(
    readFileSync(snapshotPath, "utf8")
  ) as NotionSnapshot
  modeLabel = `snapshot (${snapshotPath}, captured ${snapshot.capturedAt})`
  token = "snapshot-token"
  fetchImpl = createSnapshotFetch(snapshot)
} else {
  modeLabel = "live Notion API"
  token = liveToken!
}

console.log(`==> [1/3] Validating Notion schema contract (${modeLabel})...`)
const report = await checkNotionSchemas({ token, fetchImpl })
const markdown = formatSchemaReportMarkdown(report)

if (markdownOutPath) {
  writeFileSync(markdownOutPath, `${markdown}\n`, "utf8")
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, "utf8")
}

console.log(formatSchemaReportText(report))

if (!report.ok || (strict && report.hasWarnings)) {
  console.error(
    "\nAborting bootstrap before database writes because Notion schema validation failed."
  )
  process.exit(1)
}

if (!skipMigrate) {
  console.log("\n==> [2/3] Applying pending Prisma migrations...")
  execFileSync("bun", ["--filter", "@lesslonely/db", "migrate:deploy"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: process.env,
  })
} else {
  console.log("\n==> [2/3] Skipping Prisma migrations (--skip-migrate).")
}

console.log(`\n==> [3/3] Syncing Notion data into PostgreSQL (${modeLabel})...`)
// Recreate snapshot fetch so page cursors start from page 0 for syncNotion().
if (useSnapshot) {
  const snapshot = JSON.parse(
    readFileSync(snapshotPath, "utf8")
  ) as NotionSnapshot
  fetchImpl = createSnapshotFetch(snapshot)
}

try {
  const result = await syncNotion({ token, fetchImpl })
  console.log("Sync complete:", result)
} finally {
  if (process.env.DATABASE_URL) {
    await database().$disconnect()
  }
}
