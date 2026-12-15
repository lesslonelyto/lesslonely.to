import assert from "node:assert/strict"
import { appendFileSync, writeFileSync } from "node:fs"
import {
  checkNotionSchemas,
  formatSchemaReportMarkdown,
  formatSchemaReportText,
} from "../schema-check.ts"

const args = new Set(process.argv.slice(2))
const outputJson = args.has("--json")
const outputMarkdown = args.has("--markdown")
const strict = args.has("--strict")

const markdownOutIndex = process.argv.indexOf("--markdown-out")
const markdownOutPath =
  markdownOutIndex >= 0 ? process.argv[markdownOutIndex + 1] : undefined

const token = process.env.NOTION_TOKEN
assert(token, "Set NOTION_TOKEN in .env.local or environment variables.")

const report = await checkNotionSchemas({ token })
const markdown = formatSchemaReportMarkdown(report)

if (markdownOutPath) {
  writeFileSync(markdownOutPath, `${markdown}\n`, "utf8")
}

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, "utf8")
}

if (outputJson) {
  console.log(JSON.stringify(report, null, 2))
} else if (outputMarkdown) {
  console.log(markdown)
} else {
  console.log(formatSchemaReportText(report))
}

if (!report.ok || (strict && report.hasWarnings)) {
  process.exitCode = 1
}
