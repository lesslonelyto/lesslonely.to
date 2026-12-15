import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { captureNotionSnapshot } from "../snapshot.ts"

const outIndex = process.argv.indexOf("--out")
const outPath =
  outIndex >= 0 && process.argv[outIndex + 1]
    ? resolve(process.argv[outIndex + 1])
    : resolve(import.meta.dirname, "../../fixtures/snapshot.json")

const token = process.env.NOTION_TOKEN
assert(token, "Set NOTION_TOKEN in .env.local or environment variables.")

const snapshot = await captureNotionSnapshot({ token })
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8")

console.log(
  `Saved sanitized Notion snapshot (mapped fields only) to ${outPath}`
)
