/**
 * Compares the live Luma calendar with a saved Notion snapshot and writes a
 * report plus an updated copy of the snapshot. Reads Luma only; writes files only.
 *
 *   node packages/luma/src/cli/preview.ts --snapshot <notion.json> --out <folder> [--drafts <drafts.json>]
 *     [--hold <slug,slug>]             leave these new events out for now
 *     [--from-pull <luma-pull.json>]   reuse a saved pull instead of asking Luma again
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { NOTION_SOURCES } from "@lesslonely/notion/contract"
import type { NotionSnapshot } from "@lesslonely/notion"
import { LESSLONELY_CALENDAR_ID, pullLuma, type LumaPull } from "../client.ts"
import { normalizeEntry, type LumaEvent } from "../normalize.ts"
import {
  dayOf,
  lumaSlug,
  planChanges,
  readProperty,
  snapshotPages,
  type Drafts,
} from "../plan.ts"
import { applyPlanToSnapshot } from "../preview.ts"
import { formatPlan } from "../report.ts"

const { values } = parseArgs({
  options: {
    snapshot: { type: "string" },
    out: { type: "string" },
    drafts: { type: "string" },
    "from-pull": { type: "string" },
    hold: { type: "string" },
  },
})
assert(values.snapshot && values.out, "--snapshot and --out are required.")
const readJson = <Value>(path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as Value
const snapshot = readJson<NotionSnapshot>(values.snapshot)
const drafts = values.drafts ? readJson<Drafts>(values.drafts) : {}

const uuidFor = (value: string) => {
  const hex = createHash("sha256").update(value).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const today = dayOf(new Date())
const { fields } = NOTION_SOURCES.events
const listedSlugs = snapshotPages(snapshot, "events").flatMap((page) => {
  const slug = lumaSlug(readProperty(page, fields.url))
  const when = readProperty<{ start: string } | null>(page, fields.when)
  return slug && when && dayOf(when.start) >= today ? [slug] : []
})
const pull = values["from-pull"]
  ? readJson<LumaPull>(values["from-pull"])
  : await pullLuma({
      calendarId: LESSLONELY_CALENDAR_ID,
      extraSlugs: listedSlugs,
    })
const luma = pull.entries.map((entry) =>
  normalizeEntry(entry, pull.details[entry.event.url] ?? null)
)
const onCalendar = new Set(pull.entries.map((entry) => entry.event.url))
const offCalendar = new Map<string, LumaEvent | null>(
  listedSlugs
    .filter((slug) => !onCalendar.has(slug) && slug in pull.details)
    .map((slug) => {
      const found = pull.details[slug]
      return [
        slug,
        found
          ? normalizeEntry(
              { api_id: slug, platform: "luma", event: found.event },
              found
            )
          : null,
      ]
    })
)

const plan = planChanges({
  snapshot,
  luma,
  offCalendar,
  drafts,
  hold: new Set(values.hold?.split(",")),
  newHostId: (host) => uuidFor(`host:${host.lumaId ?? host.name}`),
})
const preview = applyPlanToSnapshot(snapshot, plan, (id) =>
  uuidFor(`event:${id}`)
)

const out = resolve(values.out)
mkdirSync(out, { recursive: true })
const save = (name: string, value: unknown) =>
  writeFileSync(
    resolve(out, name),
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`
  )
save("luma-pull.json", pull)
save("luma-events.json", luma)
save("plan.json", plan)
save("plan.md", formatPlan(plan))
save("preview-snapshot.json", preview)
console.log(
  `Read ${pull.entries.length} upcoming Luma events (pulled ${pull.fetchedAt}).\n` +
    `Unchanged ${plan.unchanged}, update ${plan.updates.length}, add ${plan.creates.length}, new hosts ${plan.newHosts.length}, to check ${plan.flags.length}.\n` +
    `Report: ${resolve(out, "plan.md")}`
)
