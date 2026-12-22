import {
  Timeline,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemGroup } from "@/components/ui/item"
import { googleEventUrl } from "@/lib/calendar"
import { torontoDateTime, torontoStartOfDay } from "@/lib/toronto"
import type { Prisma } from "@lesslonely/db"
import { groupBy, sortBy } from "lodash-es"
import Link from "next/link"
import type { FC } from "react"
import invariant from "tiny-invariant"
import { EventCalendarMenu } from "./calendar-menu"
import { EventItem } from "./event-item"

export const timelineEventSelect = {
  notionId: true,
  editedAt: true,
  name: true,
  description: true,
  url: true,
  startsAt: true,
  endsAt: true,
  coverImageUrls: true,
  priceMin: true,
  priceMax: true,
  place: true,
  series: {
    select: { notionId: true, name: true, hasNotionPage: true },
  },
  hosts: {
    where: { hasNotionPage: true },
    select: { notionId: true, name: true },
    orderBy: [{ name: "asc" }, { notionId: "asc" }],
  },
  categories: {
    select: { notionId: true, name: true, color: true },
    orderBy: { name: "asc" },
  },
} satisfies Prisma.EventSelect

export const timelineEventOrder = [
  { startsAt: { sort: "asc", nulls: "last" } },
  { name: "asc" },
  { notionId: "asc" },
] satisfies Prisma.EventOrderByWithRelationInput[]

export type TimelineEvent = Prisma.EventGetPayload<{
  select: typeof timelineEventSelect
}>

export type TimelineDay = { key: string; items: TimelineEvent[] }

export function groupEventsByDay(events: TimelineEvent[]): TimelineDay[] {
  const eventsByDay = groupBy(events, ({ startsAt }) => {
    invariant(startsAt)
    return torontoStartOfDay(torontoDateTime(startsAt)).toMillis()
  })
  return Object.entries(eventsByDay)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([key, items]) => ({ key, items }))
}

const TimelineEventEntry: FC<{ event: TimelineEvent }> = ({ event }) => {
  const { url, startsAt, series } = event
  invariant(url)
  invariant(startsAt)
  return (
    <div role="listitem">
      <EventItem event={event} url={url} />
      <Item className="py-2 pr-0">
        <ItemContent className="min-w-0 flex-row items-center gap-2 text-sm">
          {event.hosts.length > 0 && (
            <>
              <span className="shrink-0 font-heading whitespace-nowrap">
                Hosted by:
              </span>
              <div className="no-scrollbar flex min-w-0 flex-1 scroll-fade-r items-center gap-1.5 overflow-x-auto py-0.5 pr-4 scroll-fade-4">
                {event.hosts.map((host) => (
                  <Button
                    key={host.notionId}
                    variant="secondary"
                    size="xs"
                    nativeButton={false}
                    role="link"
                    className="shrink-0 bg-muted/50 font-heading font-medium whitespace-nowrap"
                    render={<Link href={`/hosts/${host.notionId}`} />}
                  >
                    {host.name}
                  </Button>
                ))}
              </div>
            </>
          )}
          <div className="ml-auto shrink-0">
            <EventCalendarMenu
              event={{
                notionId: event.notionId,
                name: event.name,
                googleUrl: googleEventUrl({
                  ...event,
                  url,
                  startsAt,
                  priceMin: event.priceMin?.toNumber() ?? null,
                  priceMax: event.priceMax?.toNumber() ?? null,
                }),
              }}
              series={
                series?.hasNotionPage
                  ? { notionId: series.notionId, name: series.name }
                  : null
              }
            />
          </div>
        </ItemContent>
      </Item>
    </div>
  )
}

/** Events grouped under Toronto calendar days. */
export const EventTimeline: FC<{
  days: TimelineDay[]
  /** Keeps day headings one level below the heading that introduces them. */
  dayHeading?: "h2" | "h4"
}> = ({ days, dayHeading: DayHeading = "h2" }) => {
  const today = torontoStartOfDay()
  const tomorrow = today.plus({ days: 1 })
  return (
    <Timeline defaultValue={0} role="list" aria-label="Events by date">
      {days.map(({ key, items }, index) => {
        const sortedEvents = sortBy(
          items,
          ({ priceMin, priceMax }) =>
            priceMin?.isZero() === false || priceMax?.isZero() === false
        )
        const date = torontoDateTime(new Date(Number(key)))
        const label = date.hasSame(today, "day")
          ? "Today"
          : date.hasSame(tomorrow, "day")
            ? "Tomorrow"
            : date.toFormat(date.year === today.year ? "MMM d" : "MMM d, yyyy")

        return (
          <TimelineItem key={key} step={index + 1} role="listitem">
            <TimelineHeader className="mb-2">
              <TimelineTitle
                render={<DayHeading />}
                className="text-base font-semibold"
              >
                <time
                  dateTime={date.toISODate() ?? undefined}
                  className="flex flex-wrap gap-x-2"
                >
                  {label}
                  <span className="font-normal text-foreground/70">
                    {date.toFormat("cccc")}
                  </span>
                </time>
              </TimelineTitle>
            </TimelineHeader>
            <TimelineIndicator className="size-2 border-0 bg-foreground/50 group-data-[orientation=vertical]/timeline:top-2" />
            <TimelineSeparator className="border-l border-dashed border-foreground/25 bg-transparent group-data-[orientation=vertical]/timeline:h-[calc(100%-0.5rem)] group-data-[orientation=vertical]/timeline:w-px group-data-[orientation=vertical]/timeline:translate-y-4" />
            <ItemGroup aria-label={date.toLocaleString({ dateStyle: "full" })}>
              {sortedEvents.map((event) => (
                <TimelineEventEntry key={event.notionId} event={event} />
              ))}
            </ItemGroup>
          </TimelineItem>
        )
      })}
    </Timeline>
  )
}
