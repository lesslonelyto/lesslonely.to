import { formatPriceLabel } from "./event-price.ts"
import { parseEventPlace } from "./event-map.ts"
import { withLumaSource } from "./luma-url.ts"
import { torontoDateTime } from "./toronto.ts"

export type CalendarEvent = {
  notionId: string
  editedAt: Date
  name: string
  description: string
  url: string
  startsAt: Date
  endsAt: Date | null
  place: unknown
  priceMin: number | null
  priceMax: number | null
  hosts: { name: string }[]
}

const encoder = new TextEncoder()

/** iCalendar text values escape these characters and keep line breaks as \n. */
function escapeText(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .replace(/[\\;,]/g, (character) => `\\${character}`)
    .replace(/\n/g, "\\n")
}

/** Wraps a line at 75 bytes, as RFC 5545 asks, without splitting a character. */
function foldLine(line: string) {
  let folded = ""
  let width = 0
  for (const character of line) {
    const size = encoder.encode(character).length
    if (width + size > 75) {
      folded += "\r\n "
      width = 1
    }
    folded += character
    width += size
  }
  return folded
}

const utcStamp = (instant: Date) =>
  instant.toISOString().replace(/[-:]|\.\d{3}/g, "")

/**
 * Notion events without a time are stored as 12:00 a.m. to 11:59 p.m. in
 * Toronto (ADR 0001). Calendars show those as all-day events, whose end date is
 * the day after the last one.
 */
function eventDates(startsAt: Date, endsAt: Date | null) {
  const start = torontoDateTime(startsAt)
  const end = endsAt && torontoDateTime(endsAt)
  if (
    end &&
    start.toFormat("HH:mm") === "00:00" &&
    end.toFormat("HH:mm") === "23:59"
  ) {
    return {
      allDay: true,
      start: start.toFormat("yyyyMMdd"),
      end: end.plus({ days: 1 }).toFormat("yyyyMMdd"),
    }
  }
  return {
    allDay: false,
    start: utcStamp(startsAt),
    end: endsAt && endsAt > startsAt ? utcStamp(endsAt) : null,
  }
}

function eventLocation(place: unknown) {
  const { name = null, address = null } = parseEventPlace(place) ?? {}
  if (!name || !address) return name ?? address
  return address.startsWith(name) ? address : `${name}, ${address}`
}

function eventDetails(event: CalendarEvent) {
  return [
    event.description.trim(),
    event.hosts.length > 0 &&
      `Hosted by ${event.hosts.map(({ name }) => name).join(", ")}`,
    `Price: ${formatPriceLabel(event.priceMin, event.priceMax)}`,
    `Details: ${withLumaSource(event.url)}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

function eventLines(event: CalendarEvent) {
  const { allDay, start, end } = eventDates(event.startsAt, event.endsAt)
  const type = allDay ? ";VALUE=DATE" : ""
  const location = eventLocation(event.place)
  return [
    "BEGIN:VEVENT",
    `UID:${event.notionId}@lesslonely.to`,
    `DTSTAMP:${utcStamp(event.editedAt)}`,
    `LAST-MODIFIED:${utcStamp(event.editedAt)}`,
    `DTSTART${type}:${start}`,
    end && `DTEND${type}:${end}`,
    `SUMMARY:${escapeText(event.name)}`,
    `DESCRIPTION:${escapeText(eventDetails(event))}`,
    location && `LOCATION:${escapeText(location)}`,
    `URL:${withLumaSource(event.url).replace(/\s/g, "%20")}`,
    "END:VEVENT",
  ].filter((line) => typeof line === "string")
}

/** Builds an iCalendar file that Apple, Google, and Outlook can open or follow. */
export function buildCalendar(name: string, events: CalendarEvent[]) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//One Less Lonely Winter//lesslonely.to//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    "X-WR-TIMEZONE:America/Toronto",
    "REFRESH-INTERVAL;VALUE=DURATION:PT3H",
    "X-PUBLISHED-TTL:PT3H",
    ...events.flatMap(eventLines),
    "END:VCALENDAR",
    "",
  ]
    .map(foldLine)
    .join("\r\n")
}

/** Opens Google Calendar with one event filled in, ready to save. */
export function googleEventUrl(event: CalendarEvent) {
  const { start, end } = eventDates(event.startsAt, event.endsAt)
  const url = new URL("https://calendar.google.com/calendar/render")
  url.searchParams.set("action", "TEMPLATE")
  url.searchParams.set("text", event.name)
  url.searchParams.set("dates", `${start}/${end ?? start}`)
  url.searchParams.set("ctz", "America/Toronto")
  url.searchParams.set("details", eventDetails(event))
  const location = eventLocation(event.place)
  if (location) url.searchParams.set("location", location)
  return url.href
}
