import assert from "node:assert/strict"
import test from "node:test"
import {
  formatRelativeEventTime,
  torontoDateTime,
  torontoStartOfDay,
} from "./toronto.ts"

test("Toronto days roll over at local midnight across the spring clock change", () => {
  const beforeMidnight = torontoDateTime(new Date("2026-03-08T04:59:59Z"))
  const afterMidnight = torontoDateTime(new Date("2026-03-08T05:00:00Z"))
  const nextMidnight = torontoDateTime(new Date("2026-03-09T04:00:00Z"))

  assert.equal(torontoStartOfDay(beforeMidnight).toISODate(), "2026-03-07")
  assert.equal(torontoStartOfDay(afterMidnight).toISODate(), "2026-03-08")
  assert.equal(torontoStartOfDay(nextMidnight).toISODate(), "2026-03-09")
})

test("formatRelativeEventTime produces human-friendly Toronto relative labels", () => {
  const now = new Date("2026-12-15T21:57:00Z") // 4:57 PM EST in Toronto

  assert.equal(
    formatRelativeEventTime(new Date("2026-12-15T21:30:00Z"), {
      now,
      endsAt: new Date("2026-12-15T23:30:00Z"),
    }),
    "Happening now"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-15T22:00:00Z"), { now }),
    "Starting now"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-15T22:30:00Z"), { now }),
    "Starts in 33 min"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-15T23:00:00Z"), { now }),
    "Starts in 1 hr"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-16T00:30:00Z"), { now }),
    "Starts in 2 hr 33 min"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-16T23:00:00Z"), { now }),
    "Tomorrow"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-18T23:00:00Z"), { now }),
    "In 3 days"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2026-12-23T23:00:00Z"), { now }),
    "Next week"
  )
  assert.equal(
    formatRelativeEventTime(new Date("2027-01-15T23:00:00Z"), { now }),
    null
  )
})
