import {
  calendarNotFound,
  calendarResponse,
  followedEvents,
  siteCalendarName,
} from "@/lib/calendar-feed"
import { isNotionId } from "@/lib/notion-id"
import { database } from "@lesslonely/db"

export const dynamic = "force-dynamic"

/** One host's published events, for calendar apps to follow. */
export async function GET(
  _request: Request,
  { params }: RouteContext<"/hosts/[notionId]/calendar.ics">
) {
  const { notionId } = await params
  if (!isNotionId(notionId)) return calendarNotFound()

  const host = await database().host.findUnique({
    where: { notionId, hasNotionPage: true },
    select: { name: true },
  })
  if (!host) return calendarNotFound()

  return calendarResponse(
    `${host.name} | ${siteCalendarName}`,
    await followedEvents({ hosts: { some: { notionId } } })
  )
}
