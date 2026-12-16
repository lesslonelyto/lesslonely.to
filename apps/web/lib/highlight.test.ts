import assert from "node:assert/strict"
import test from "node:test"
import { buildHighlightSegments } from "./highlight.ts"

test("buildHighlightSegments highlights exact, prefix, accented, and fuzzy typo matches", () => {
  assert.deepEqual(buildHighlightSegments("Social Reading Night #39", "read"), [
    { text: "Social ", match: false },
    { text: "Read", match: true },
    { text: "ing Night #39", match: false },
  ])

  assert.deepEqual(
    buildHighlightSegments("Matriarchy Café", "matriarcy cafe"),
    [
      { text: "Matriarchy", match: true },
      { text: " ", match: false },
      { text: "Café", match: true },
    ]
  )

  assert.deepEqual(
    buildHighlightSegments("Harold Night: Improv Comedy", "imporv"),
    [
      { text: "Harold Night: ", match: false },
      { text: "Improv", match: true },
      { text: " Comedy", match: false },
    ]
  )

  assert.deepEqual(buildHighlightSegments("Social Reading Night", "readng"), [
    { text: "Social ", match: false },
    { text: "Reading", match: true },
    { text: " Night", match: false },
  ])

  assert.deepEqual(buildHighlightSegments("Quiet Smile", ""), [
    { text: "Quiet Smile", match: false },
  ])
})
