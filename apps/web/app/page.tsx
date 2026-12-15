import {
  Timeline,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Item, ItemContent, ItemGroup } from "@/components/ui/item"
import {
  buildDateRibbonSummary,
  matchesDateFilter,
  parseEventPlace,
  parseHomepageFilters,
  type MapEvent,
} from "@/lib/event-map"
import { torontoDateTime, torontoStartOfDay } from "@/lib/toronto"
import { Calendar04Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { database } from "@lesslonely/db"
import { groupBy, sortBy } from "lodash-es"
import type { Metadata, ResolvingMetadata } from "next"
import Link from "next/link"
import { cache } from "react"
import invariant from "tiny-invariant"
import { EventCategoryFilter } from "./event-category-filter"
import { EventDiscoveryControls } from "./event-discovery-controls"
import { EventItem } from "./event-item"
import { EventMapLoader } from "./event-map-loader"

export const dynamic = "force-dynamic"

const getCategories = cache(() =>
  database().eventCategory.findMany({
    select: { notionId: true, name: true, color: true },
    orderBy: [{ name: "asc" }, { notionId: "asc" }],
  })
)

export async function generateMetadata(
  { searchParams }: PageProps<"/">,
  parent: ResolvingMetadata
): Promise<Metadata> {
  const { categoryId, view } = parseHomepageFilters(await searchParams)
  const siteTitle = (await parent).title?.absolute

  if (categoryId) {
    const categories = await getCategories()
    const category = categories.find(({ notionId }) => notionId === categoryId)
    if (category) {
      const label = view === "map" ? `${category.name} Map` : category.name
      return {
        title: siteTitle ? `${label} | ${siteTitle}` : label,
      }
    }
  }

  if (view === "map") {
    return {
      title: siteTitle ? `Event Map | ${siteTitle}` : "Event Map",
    }
  }

  return {}
}

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const filters = parseHomepageFilters(await searchParams)
  const today = torontoStartOfDay()
  const tomorrow = today.plus({ days: 1 })
  const db = database()
  const categoriesQuery = getCategories()

  const eventsQuery = db.event.findMany({
    where: {
      hasNotionPage: true,
      url: {
        not: null,
      },
      startsAt: { gte: today.toJSDate() },
      categories: filters.categoryId
        ? { some: { notionId: filters.categoryId } }
        : undefined,
      AND:
        filters.price === "free"
          ? [
              { OR: [{ priceMin: null }, { priceMin: 0 }] },
              { OR: [{ priceMax: null }, { priceMax: 0 }] },
            ]
          : undefined,
    },
    select: {
      notionId: true,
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
        select: { notionId: true, name: true },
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
    },
    orderBy: [
      { startsAt: { sort: "asc", nulls: "last" } },
      { name: "asc" },
      { notionId: "asc" },
    ],
  })
  const [categories, upcomingEvents] = await Promise.all([
    categoriesQuery,
    eventsQuery,
  ])

  const ribbonSourceEvents =
    filters.view === "map"
      ? upcomingEvents.filter((event) => Boolean(parseEventPlace(event.place)))
      : upcomingEvents
  const dateRibbon = buildDateRibbonSummary(
    ribbonSourceEvents.map((event) => event.startsAt)
  )

  const events = upcomingEvents.filter((event) =>
    matchesDateFilter(event.startsAt, filters)
  )

  const mapEvents: MapEvent[] = []
  for (const event of events) {
    const place = parseEventPlace(event.place)
    if (!place || !event.url) continue
    mapEvents.push({
      notionId: event.notionId,
      name: event.name,
      description: event.description,
      url: event.url,
      startsAtIso: event.startsAt ? event.startsAt.toISOString() : null,
      endsAtIso: event.endsAt ? event.endsAt.toISOString() : null,
      seriesId: event.series?.notionId ?? null,
      seriesName: event.series?.name ?? null,
      coverImageUrls: event.coverImageUrls,
      priceMin: event.priceMin ? event.priceMin.toNumber() : null,
      priceMax: event.priceMax ? event.priceMax.toNumber() : null,
      place,
      hosts: event.hosts,
      categories: event.categories,
    })
  }
  const unmappedCount = events.length - mapEvents.length

  const hasActiveFilter = Boolean(
    filters.categoryId ||
    filters.when !== "all" ||
    filters.day ||
    filters.price !== "all"
  )

  const eventsByDay = groupBy(events, ({ startsAt }) => {
    invariant(startsAt)
    return torontoStartOfDay(torontoDateTime(startsAt)).toMillis()
  })

  return (
    <main className="flex w-full max-w-xl flex-col gap-4">
      <EventDiscoveryControls
        view={filters.view}
        when={filters.when}
        day={filters.day}
        price={filters.price}
        mappedCount={mapEvents.length}
        dateRibbon={dateRibbon}
      />
      <EventCategoryFilter
        categories={categories}
        categoryId={filters.categoryId}
      />
      {filters.view === "map" ? (
        <EventMapLoader events={mapEvents} unmappedCount={unmappedCount} />
      ) : events.length === 0 ? (
        <Empty className="border bg-card/85 backdrop-blur-sm">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={Calendar04Icon} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              {hasActiveFilter
                ? "No upcoming events match these filters."
                : "No events yet."}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <Timeline defaultValue={0} role="list" aria-label="Events by date">
          {Object.entries(eventsByDay).map(([day, dayEvents], index) => {
            const sortedEvents = sortBy(
              dayEvents,
              ({ priceMin, priceMax }) =>
                priceMin?.isZero() === false || priceMax?.isZero() === false
            )
            const date = torontoDateTime(new Date(Number(day)))
            const label = date.hasSame(today, "day")
              ? "Today"
              : date.hasSame(tomorrow, "day")
                ? "Tomorrow"
                : date.toFormat(
                    date.year === today.year ? "MMM d" : "MMM d, yyyy"
                  )

            return (
              <TimelineItem key={day} step={index + 1} role="listitem">
                <TimelineHeader className="mb-2">
                  <TimelineTitle
                    render={<h2 />}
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
                <ItemGroup
                  aria-label={date.toLocaleString({ dateStyle: "full" })}
                >
                  {sortedEvents.map((event) => {
                    invariant(typeof event.url === "string")
                    return (
                      <div key={event.notionId} role="listitem">
                        <EventItem event={event} url={event.url} />
                        {event.hosts.length > 0 && (
                          <Item className="py-2">
                            <ItemContent className="flex-row items-center gap-2 text-sm">
                              <span className="font-heading">Hosted by:</span>
                              {event.hosts.map((host) => (
                                <Button
                                  key={host.notionId}
                                  variant="secondary"
                                  size="xs"
                                  nativeButton={false}
                                  role="link"
                                  className="bg-muted/50 font-heading font-medium"
                                  render={
                                    <Link href={`/hosts/${host.notionId}`} />
                                  }
                                >
                                  {host.name}
                                </Button>
                              ))}
                            </ItemContent>
                          </Item>
                        )}
                      </div>
                    )
                  })}
                </ItemGroup>
              </TimelineItem>
            )
          })}
        </Timeline>
      )}
    </main>
  )
}
