import assert from "node:assert/strict"
import { test } from "node:test"
import { formatPriceLabel } from "./event-price.ts"

test("a single present bound renders that value, not a $0 range", () => {
  // Regression: a missing bound used to coerce to $0 and show "$0 - $X".
  assert.equal(formatPriceLabel(20, null), formatPriceLabel(20, 20))
  assert.equal(formatPriceLabel(null, 20), formatPriceLabel(20, 20))
  assert.doesNotMatch(formatPriceLabel(20, null), / - /)
  assert.doesNotMatch(formatPriceLabel(null, 20), / - /)
  assert.notEqual(formatPriceLabel(20, null), "Free")
})

test("no pricing, or both bounds zero, is Free", () => {
  assert.equal(formatPriceLabel(null, null), "Free")
  assert.equal(formatPriceLabel(undefined, undefined), "Free")
  assert.equal(formatPriceLabel(0, 0), "Free")
  assert.equal(formatPriceLabel(0, null), "Free")
})

test("two distinct bounds render a range", () => {
  assert.match(formatPriceLabel(20, 50), / - /)
})

test("equal bounds render a single value", () => {
  assert.doesNotMatch(formatPriceLabel(30, 30), / - /)
  assert.notEqual(formatPriceLabel(30, 30), "Free")
})
