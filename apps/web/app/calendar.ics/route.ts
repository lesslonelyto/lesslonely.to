import {
  calendarResponse,
  followedEvents,
  siteCalendarName,
} from "@/lib/calendar-feed"

export const dynamic = "force-dynamic"

/** Every published event, for calendar apps to follow. */
export async function GET() {
  return calendarResponse(siteCalendarName, await followedEvents())
}
