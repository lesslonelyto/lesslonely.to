import assert from "node:assert/strict"
import { test } from "node:test"
import { withLumaSource } from "./luma-url.ts"

test("attributes Luma links while preserving other parameters and fragments", () => {
  assert.equal(
    withLumaSource("https://luma.com/event?coupon=SAVE&utm_source=old#tickets"),
    "https://luma.com/event?coupon=SAVE&utm_source=lesslonely.to#tickets"
  )
  assert.equal(
    withLumaSource("https://lu.ma/event"),
    "https://lu.ma/event?utm_source=lesslonely.to"
  )
})

test("leaves other URLs and invalid input intact", () => {
  for (const href of ["https://luma.com.example.org/event", "invalid"]) {
    assert.equal(withLumaSource(href), href)
  }
})
