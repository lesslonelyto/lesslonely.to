import assert from "node:assert/strict"
import test from "node:test"
import { torontoDateTime, torontoStartOfDay } from "./toronto.ts"

test("Toronto days roll over at local midnight across the spring clock change", () => {
  const beforeMidnight = torontoDateTime(new Date("2026-03-08T04:59:00Z"))
  const afterMidnight = torontoDateTime(new Date("2026-03-08T05:00:00Z"))

  assert.equal(beforeMidnight.toISODate(), "2026-03-07")
  assert.equal(afterMidnight.toISODate(), "2026-03-08")
  assert.equal(
    torontoStartOfDay(afterMidnight.plus({ days: 1 }))
      .toJSDate()
      .toISOString(),
    "2026-03-09T04:00:00.000Z"
  )
})
