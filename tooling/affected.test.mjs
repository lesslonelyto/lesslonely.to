import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import test from "node:test"
import {
  affectedWorkspaces,
  changedSince,
  readWorkspaces,
} from "./affected.mjs"

const workspaces = [
  { name: "db", dir: "packages/db", dependsOn: [] },
  { name: "notion", dir: "packages/notion", dependsOn: ["db"] },
  { name: "web", dir: "apps/web", dependsOn: ["notion"] },
  { name: "bot", dir: "apps/bot", dependsOn: ["notion"] },
]
const affected = (...files) => affectedWorkspaces(files, workspaces)

test("a change to one app leaves the other app alone", () => {
  assert.deepEqual(affected("apps/bot/src/main.ts"), ["bot"])
  assert.deepEqual(affected("apps/web/app/page.tsx"), ["web"])
})

test("a shared package affects everything that depends on it", () => {
  assert.deepEqual(affected("packages/notion/src/sync.ts"), [
    "bot",
    "notion",
    "web",
  ])
  assert.deepEqual(affected("packages/db/src/index.ts"), [
    "bot",
    "db",
    "notion",
    "web",
  ])
})

test("docs affect no workspace, but Markdown inside one does", () => {
  assert.deepEqual(affected("docs/quality/gates.md", "README.md"), [])
  assert.deepEqual(affected("apps/bot/skills/reminders.md"), ["bot"])
})

test("shared, unknown or missing information affects everything", () => {
  const everything = ["bot", "db", "notion", "web"]
  for (const file of [
    "bun.lock",
    "package.json",
    "tsconfig.base.json",
    ".github/workflows/ci.yml",
    "tooling/affected.mjs",
    "something-new.json",
  ]) {
    assert.deepEqual(affected("apps/bot/a.ts", file), everything, file)
  }
  assert.deepEqual(affectedWorkspaces(null, workspaces), everything)
})

test("an unusable base commit means everything changed", () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim()
  for (const base of [undefined, "", "0".repeat(40), "f".repeat(40), head]) {
    assert.equal(changedSince(base), null)
  }
})

test("CI can typecheck and test every workspace on its own", () => {
  const found = readWorkspaces()
  const web = found.find(({ name }) => name === "@lesslonely/web")
  assert.ok(web?.dependsOn.includes("@lesslonely/db"))
  for (const { name, scripts } of found) {
    for (const script of ["typecheck", "test"]) {
      assert.ok(scripts.includes(script), `${name} needs a ${script} script.`)
    }
  }
})
