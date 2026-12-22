import {
  calendarNotFound,
  calendarResponse,
  publishedEvent,
} from "@/lib/calendar-feed"
import { isNotionId } from "@/lib/notion-id"

export const dynamic = "force-dynamic"

/** A one-time copy of a single event. */
export async function GET(
  _request: Request,
  { params }: RouteContext<"/events/[notionId]/calendar.ics">
) {
  const { notionId } = await params
  if (!isNotionId(notionId)) return calendarNotFound()

  const event = await publishedEvent(notionId)
  if (!event) return calendarNotFound()

  return calendarResponse(event.name, [event], "event.ics")
}
