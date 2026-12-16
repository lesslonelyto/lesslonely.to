import assert from "node:assert/strict"
import test from "node:test"
import { buildPrefixTsQuery, normalizeSearchQuery } from "./search.ts"

test("normalizeSearchQuery trims, collapses whitespace, strips null bytes, and caps length", () => {
  assert.equal(normalizeSearchQuery(null), "")
  assert.equal(normalizeSearchQuery("   "), "")
  assert.equal(
    normalizeSearchQuery("  coffee\0   reading\t\nnight "),
    "coffee reading night"
  )
  assert.equal(normalizeSearchQuery("a".repeat(150)).length, 100)
})

test("buildPrefixTsQuery creates safe PostgreSQL prefix tsquery expressions", () => {
  assert.equal(buildPrefixTsQuery("read book"), "read:* & book:*")
  assert.equal(buildPrefixTsQuery("Matriarchy Café!"), "matriarchy:* & cafe:*")
  assert.equal(buildPrefixTsQuery("a & b | !"), null)
  assert.equal(buildPrefixTsQuery("   "), null)
  assert.equal(
    buildPrefixTsQuery("social reading night #39 + book swap"),
    "social:* & reading:* & night:* & 39:* & book:* & swap:*"
  )
})
