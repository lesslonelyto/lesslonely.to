import assert from "node:assert/strict"
import test from "node:test"
import {
  buildCalendar,
  googleEventUrl,
  type CalendarEvent,
} from "./calendar.ts"
import { followLinks } from "./calendar-links.ts"

const event: CalendarEvent = {
  notionId: "430d87c5-7a36-8061-bfcb-000b5c41aaa7",
  editedAt: new Date("2026-12-20T15:04:05.678Z"),
  name: "Social Reading Night",
  description: "Bring a book.",
  url: "https://luma.com/reading",
  startsAt: new Date("2026-12-22T23:00:00Z"),
  endsAt: new Date("2026-12-23T01:30:00Z"),
  place: {
    lat: 43.65,
    lon: -79.38,
    name: "City Hall",
    address: "100 Queen St W, Toronto",
  },
  priceMin: null,
  priceMax: null,
  hosts: [{ name: "Quiet Smile" }, { name: "QS Experiences" }],
}

const unfold = (calendar: string) =>
  calendar.replaceAll("\r\n ", "").split("\r\n")

test("a calendar event carries the time, place, hosts, price, and link", () => {
  const lines = unfold(buildCalendar("Winter", [event]))
  assert.equal(lines[0], "BEGIN:VCALENDAR")
  assert(lines.includes("X-WR-CALNAME:Winter"))
  assert(lines.includes(`UID:${event.notionId}@lesslonely.to`))
  assert(lines.includes("DTSTAMP:20261220T150405Z"))
  assert(lines.includes("DTSTART:20261222T230000Z"))
  assert(lines.includes("DTEND:20261223T013000Z"))
  assert(lines.includes("LOCATION:City Hall\\, 100 Queen St W\\, Toronto"))
  assert(
    lines.includes(
      "DESCRIPTION:Bring a book.\\n\\nHosted by Quiet Smile\\, QS Experiences\\n\\nPrice: Free\\n\\nDetails: https://luma.com/reading?utm_source=lesslonely.to"
    )
  )
  assert(
    lines.includes("URL:https://luma.com/reading?utm_source=lesslonely.to")
  )
})

test("event text cannot break out of its line or add calendar fields", () => {
  const lines = unfold(
    buildCalendar("Winter", [
      {
        ...event,
        name: "Yoga; tea, cake\r\nEND:VEVENT\\",
        url: "https://example.com/a\r\nATTACH:https://example.com",
      },
    ])
  )
  assert(lines.includes("SUMMARY:Yoga\\; tea\\, cake\\nEND:VEVENT\\\\"))
  assert.equal(lines.filter((line) => line === "END:VEVENT").length, 1)
  assert(!lines.some((line) => line.startsWith("ATTACH")))
})

test("long lines wrap at 75 bytes without splitting characters", () => {
  const description = "Café ❄️ winter 雪 ".repeat(20).trim()
  const calendar = buildCalendar("Winter", [{ ...event, description }])
  for (const line of calendar.split("\r\n")) {
    assert(Buffer.byteLength(line) <= 75, line)
  }
  assert(
    unfold(calendar).some((line) =>
      line.startsWith(`DESCRIPTION:${description}`)
    )
  )
})

test("events saved without a time become all-day events", () => {
  const lines = unfold(
    buildCalendar("Winter", [
      {
        ...event,
        startsAt: new Date("2027-01-16T05:00:00Z"),
        endsAt: new Date("2027-01-18T04:59:00Z"),
      },
    ])
  )
  assert(lines.includes("DTSTART;VALUE=DATE:20270116"))
  assert(lines.includes("DTEND;VALUE=DATE:20270118"))
})

test("a missing end time or place is left out", () => {
  const lines = unfold(
    buildCalendar("Winter", [{ ...event, endsAt: null, place: null }])
  )
  assert(!lines.some((line) => /^(DTEND|LOCATION)/.test(line)))
})

test("the Google Calendar link fills in the event", () => {
  const { searchParams } = new URL(googleEventUrl(event))
  assert.equal(searchParams.get("text"), "Social Reading Night")
  assert.equal(searchParams.get("dates"), "20261222T230000Z/20261223T013000Z")
  assert.equal(
    searchParams.get("location"),
    "City Hall, 100 Queen St W, Toronto"
  )
})

test("follow links point calendar apps at the same address", () => {
  assert.deepEqual(followLinks("/calendar.ics", "https://lesslonely.to"), {
    copy: "https://lesslonely.to/calendar.ics",
    app: "webcal://lesslonely.to/calendar.ics",
    google:
      "https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Flesslonely.to%2Fcalendar.ics",
  })
})
