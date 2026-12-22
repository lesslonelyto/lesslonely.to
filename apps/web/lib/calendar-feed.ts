import { database, type Prisma } from "@lesslonely/db"
import { buildCalendar, type CalendarEvent } from "./calendar"
import { torontoStartOfDay } from "./toronto"

/** Past events stay for a while so they don't vanish the day after someone went. */
const PAST_DAYS = 30

export const siteCalendarName = "One Less Lonely Winter"

/** The homepage's publication rule: still in Notion, linked, and dated. */
const published = {
  hasNotionPage: true,
  url: { not: null },
  startsAt: { not: null },
} satisfies Prisma.EventWhereInput

const calendarSelect = {
  notionId: true,
  editedAt: true,
  name: true,
  description: true,
  url: true,
  startsAt: true,
  endsAt: true,
  place: true,
  priceMin: true,
  priceMax: true,
  hosts: {
    where: { hasNotionPage: true },
    select: { name: true },
    orderBy: [{ name: "asc" }, { notionId: "asc" }],
  },
} satisfies Prisma.EventSelect

type CalendarRow = Prisma.EventGetPayload<{ select: typeof calendarSelect }>

export function toCalendarEvent(row: CalendarRow): CalendarEvent | null {
  const { url, startsAt, priceMin, priceMax } = row
  if (!url || !startsAt) return null
  return {
    ...row,
    url,
    startsAt,
    priceMin: priceMin?.toNumber() ?? null,
    priceMax: priceMax?.toNumber() ?? null,
  }
}

export async function followedEvents(where: Prisma.EventWhereInput = {}) {
  const rows = await database().event.findMany({
    where: {
      AND: [
        published,
        where,
        {
          startsAt: {
            gte: torontoStartOfDay().minus({ days: PAST_DAYS }).toJSDate(),
          },
        },
      ],
    },
    select: calendarSelect,
    orderBy: [{ startsAt: "asc" }, { notionId: "asc" }],
  })
  return rows.map(toCalendarEvent).filter((event) => event !== null)
}

export async function publishedEvent(notionId: string) {
  const row = await database().event.findFirst({
    where: { ...published, notionId },
    select: calendarSelect,
  })
  return row && toCalendarEvent(row)
}

export function calendarResponse(
  name: string,
  events: CalendarEvent[],
  filename = "lesslonely.ics"
) {
  return new Response(buildCalendar(name, events), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${filename}"`,
      // Calendar apps poll all day; Notion only syncs hourly.
      "Cache-Control":
        "public, max-age=0, s-maxage=900, stale-while-revalidate=3600",
    },
  })
}

export const calendarNotFound = () =>
  new Response("Calendar not found.", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  })
