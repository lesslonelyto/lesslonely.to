import {
  calendarNotFound,
  calendarResponse,
  followedEvents,
  siteCalendarName,
} from "@/lib/calendar-feed"
import { isNotionId } from "@/lib/notion-id"
import { database } from "@lesslonely/db"

export const dynamic = "force-dynamic"

/** One series' published events, for calendar apps to follow. */
export async function GET(
  _request: Request,
  { params }: RouteContext<"/series/[notionId]/calendar.ics">
) {
  const { notionId } = await params
  if (!isNotionId(notionId)) return calendarNotFound()

  const series = await database().eventSeries.findUnique({
    where: { notionId, hasNotionPage: true },
    select: { name: true },
  })
  if (!series) return calendarNotFound()

  return calendarResponse(
    `${series.name} | ${siteCalendarName}`,
    await followedEvents({ seriesId: notionId })
  )
}
