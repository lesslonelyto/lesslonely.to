import assert from "node:assert/strict"
import test from "node:test"
import { dateColumns } from "./notion-sync.ts"

test("date-only event bounds follow Toronto clock changes", () => {
  for (const { start, end, expectedStart, expectedEnd } of [
    {
      start: "2026-03-08",
      end: null,
      expectedStart: "2026-03-08T05:00:00.000Z",
      expectedEnd: "2026-03-09T03:59:00.000Z",
    },
    {
      start: "2026-10-31",
      end: "2026-11-01",
      expectedStart: "2026-10-31T04:00:00.000Z",
      expectedEnd: "2026-11-02T04:59:00.000Z",
    },
  ]) {
    const bounds = dateColumns({ start, end, time_zone: null })
    assert.equal(bounds.startsAt?.toISOString(), expectedStart)
    assert.equal(bounds.endsAt?.toISOString(), expectedEnd)
  }
})

test("timed and undated events retain their original bounds", () => {
  assert.deepEqual(
    dateColumns({
      start: "2026-12-08T14:30:00-05:00",
      end: null,
      time_zone: null,
    }),
    { startsAt: new Date("2026-12-08T19:30:00Z"), endsAt: null, timeZone: null }
  )
  assert.deepEqual(dateColumns(null), {
    startsAt: null,
    endsAt: null,
    timeZone: null,
  })
})
