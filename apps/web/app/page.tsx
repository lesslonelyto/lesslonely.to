import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  buildDateRibbonSummary,
  matchesDateFilter,
  parseEventPlace,
  parseHomepageFilters,
  type MapEvent,
} from "@/lib/event-map"
import { paginateByDay } from "@/lib/pagination"
import { torontoStartOfDay } from "@/lib/toronto"
import { Calendar04Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { database, searchEventIds } from "@lesslonely/db"
import type { Metadata, ResolvingMetadata } from "next"
import Link from "next/link"
import { cache } from "react"
import { EventCategoryFilter } from "./event-category-filter"
import { EventDiscoveryControls } from "./event-discovery-controls"
import { EventMapLoader } from "./event-map-loader"
import {
  EventTimeline,
  groupEventsByDay,
  timelineEventOrder,
  timelineEventSelect,
} from "./event-timeline"
import { PaginationBar } from "./pagination-bar"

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
  const db = database()
  const categoriesQuery = getCategories()
  const searchMatchesQuery = filters.q
    ? searchEventIds(db, filters.q, today.toJSDate())
    : Promise.resolve(null)

  const [categories, searchMatches] = await Promise.all([
    categoriesQuery,
    searchMatchesQuery,
  ])

  const matchedIds = searchMatches?.map((match) => match.notionId) ?? null
  const upcomingEvents =
    matchedIds && matchedIds.length === 0
      ? []
      : await db.event.findMany({
          where: {
            hasNotionPage: true,
            url: {
              not: null,
            },
            startsAt: { gte: today.toJSDate() },
            notionId: matchedIds ? { in: matchedIds } : undefined,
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
          select: timelineEventSelect,
          orderBy: timelineEventOrder,
        })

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
    filters.q ||
    filters.categoryId ||
    filters.when !== "all" ||
    filters.day ||
    filters.price !== "all"
  )

  const listPagination = paginateByDay(
    groupEventsByDay(events),
    filters.page,
    12
  )
  const searchSummary = filters.q
    ? `${events.length} ${events.length === 1 ? "event" : "events"} matching “${filters.q}”${
        filters.view === "map" ? ` (${mapEvents.length} on map)` : ""
      }`
    : null

  const activeQueryParams = {
    view: filters.view === "map" ? "map" : null,
    category: filters.categoryId,
    when: filters.when === "all" ? null : filters.when,
    day: filters.day,
    price: filters.price === "free" ? "free" : null,
    q: filters.q || null,
  }

  return (
    <main className="flex w-full max-w-xl flex-col gap-3">
      <div className="flex flex-col gap-2">
        <EventDiscoveryControls
          view={filters.view}
          when={filters.when}
          day={filters.day}
          price={filters.price}
          query={filters.q}
          mappedCount={mapEvents.length}
          dateRibbon={dateRibbon}
        />
        <EventCategoryFilter
          categories={categories}
          categoryId={filters.categoryId}
        />
        {searchSummary && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            {searchSummary}
          </p>
        )}
      </div>
      {filters.view === "map" ? (
        <EventMapLoader events={mapEvents} unmappedCount={unmappedCount} />
      ) : events.length === 0 ? (
        <Empty className="border bg-card/85 backdrop-blur-sm">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={Calendar04Icon} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              {filters.q
                ? `No upcoming events match “${filters.q}”.`
                : hasActiveFilter
                  ? "No upcoming events match these filters."
                  : "No events yet."}
            </EmptyTitle>
            {hasActiveFilter && (
              <EmptyDescription>
                Try a different keyword or clear active filters to browse all
                upcoming Toronto events.
              </EmptyDescription>
            )}
          </EmptyHeader>
          {hasActiveFilter && (
            <Button
              variant="secondary"
              size="sm"
              nativeButton={false}
              role="link"
              className="font-heading font-medium"
              render={<Link href="/" />}
            >
              Clear filters
            </Button>
          )}
        </Empty>
      ) : (
        <div className="flex flex-col gap-4">
          <EventTimeline days={listPagination.groups} />
          <PaginationBar
            basePath="/"
            params={activeQueryParams}
            page={listPagination.page}
            totalPages={listPagination.totalPages}
            totalItems={listPagination.totalItems}
            startItem={listPagination.startItem}
            endItem={listPagination.endItem}
            itemLabel="events"
            pageNumbers={listPagination.pageNumbers}
          />
        </div>
      )}
    </main>
  )
}
