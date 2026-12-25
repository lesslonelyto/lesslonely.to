/**
 * Writes a reviewed plan to Notion. Without --approve it only prints the plan's
 * approval code and what would be written.
 *
 *   node packages/luma/src/cli/apply.ts --plan <plan.json> --snapshot <notion.json> --token-file <file> [--approve <code>]
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { appendFileSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { parseArgs } from "node:util"
import type { NotionSnapshot } from "@lesslonely/notion"
import { notionProperties, writePlan } from "../notion-writer.ts"
import type { SyncPlan } from "../plan.ts"

const { values } = parseArgs({
  options: {
    plan: { type: "string" },
    snapshot: { type: "string" },
    "token-file": { type: "string" },
    approve: { type: "string" },
  },
})
assert(values.plan && values.snapshot, "--plan and --snapshot are required.")
const planText = readFileSync(values.plan, "utf8")
const snapshotText = readFileSync(values.snapshot, "utf8")
const plan = JSON.parse(planText) as SyncPlan
const snapshot = JSON.parse(snapshotText) as NotionSnapshot
const code = createHash("sha256")
  .update(planText)
  .update(snapshotText)
  .digest("hex")
  .slice(0, 10)

if (!values.approve) {
  const build = notionProperties(snapshot)
  for (const host of plan.newHosts) {
    console.log("ADD HOST ", host.name, Object.keys(build.newHost(host)))
  }
  for (const create of plan.creates) {
    const properties = build.newEvent(create, create.fields.hostIds)
    console.log("ADD EVENT", create.fields.name, Object.keys(properties))
  }
  for (const update of plan.updates) {
    const properties = build.event(update.set, update.name)
    console.log("UPDATE   ", update.name, JSON.stringify(properties))
  }
  console.log(`\nNothing written. Approval code for this exact plan: ${code}`)
} else {
  assert.equal(values.approve, code, "The plan changed since it was approved.")
  assert(values["token-file"], "--token-file is required to write.")
  const token = readFileSync(values["token-file"], "utf8").trim()
  const journal = resolve(dirname(values.plan), `journal-${code}.jsonl`)
  const counts: Record<string, number> = {}
  await writePlan({
    plan,
    snapshot,
    token,
    record: (entry) => {
      appendFileSync(journal, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      counts[entry.action] = (counts[entry.action] ?? 0) + 1
      console.log(entry.action, "|", entry.name, "|", entry.detail ?? "")
    },
  })
  console.log("Done:", counts, `\nJournal: ${journal}`)
}
