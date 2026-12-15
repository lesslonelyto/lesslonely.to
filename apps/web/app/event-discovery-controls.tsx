"use client"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type {
  DateRibbonSummary,
  EventPriceFilter,
  EventViewMode,
  EventWhenFilter,
} from "@/lib/event-map"
import {
  ListViewIcon,
  MapsIcon,
  Ticket01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useRouter, useSearchParams } from "next/navigation"

type EventDiscoveryControlsProps = {
  view: EventViewMode
  when: EventWhenFilter
  day: string | null
  price: EventPriceFilter
  mappedCount: number
  dateRibbon: DateRibbonSummary
}

const activeItemClass =
  "aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:shadow-xs"

export function EventDiscoveryControls({
  view,
  when,
  day,
  price,
  mappedCount,
  dateRibbon,
}: EventDiscoveryControlsProps) {
  const router = useRouter()
  const searchParams = useSearchParams()

  function updateParams(updates: Record<string, string | null>) {
    const currentQuery = searchParams.toString()
    const params = new URLSearchParams(currentQuery)
    for (const [key, value] of Object.entries(updates)) {
      if (value === null) params.delete(key)
      else params.set(key, value)
    }
    const nextQuery = params.toString()
    if (nextQuery !== currentQuery) {
      router.push(nextQuery ? `/?${nextQuery}` : "/", { scroll: false })
    }
  }

  const isAllActive = !day && when === "all"
  const isNextWeekActive = !day && when === "next-week"
  const isLaterActive = !day && when === "later"
  const showDateRibbon =
    dateRibbon.allCount > 0 || Boolean(day) || when !== "all"

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          aria-label="Event view mode"
          size="sm"
          value={[view]}
          className="rounded-lg border border-border/70 bg-card/90 p-0.5 shadow-xs backdrop-blur-sm"
          onValueChange={([next]) => {
            if (!next) return
            updateParams({ view: next === "map" ? "map" : null })
          }}
        >
          <ToggleGroupItem
            value="list"
            className={`gap-1.5 rounded-md font-heading ${activeItemClass}`}
          >
            <HugeiconsIcon
              icon={ListViewIcon}
              className="size-3.5"
              aria-hidden="true"
            />
            List
          </ToggleGroupItem>
          <ToggleGroupItem
            value="map"
            className={`gap-1.5 rounded-md font-heading ${activeItemClass}`}
          >
            <HugeiconsIcon
              icon={MapsIcon}
              className="size-3.5"
              aria-hidden="true"
            />
            Map
            {mappedCount > 0 && (
              <span className="text-xs opacity-80">({mappedCount})</span>
            )}
          </ToggleGroupItem>
        </ToggleGroup>

        <Button
          type="button"
          size="sm"
          variant={price === "free" ? "default" : "secondary"}
          aria-pressed={price === "free"}
          className="rounded-lg border border-border/70 font-heading font-medium shadow-xs"
          onClick={() =>
            updateParams({ price: price === "free" ? null : "free" })
          }
        >
          <HugeiconsIcon
            icon={Ticket01Icon}
            data-icon="inline-start"
            aria-hidden="true"
          />
          Free
        </Button>
      </div>

      {showDateRibbon && (
        <div
          role="group"
          aria-label="Browse events by date"
          className="ll-ribbon-scroll flex max-w-full items-stretch gap-1.5 overflow-x-auto pb-0.5"
        >
          <Button
            type="button"
            variant={isAllActive ? "default" : "secondary"}
            aria-pressed={isAllActive}
            className="h-auto shrink-0 flex-col gap-0.5 rounded-xl border border-border/70 px-3 py-1.5 font-heading shadow-xs"
            onClick={() => updateParams({ when: null, day: null })}
          >
            <span className="text-[10px] font-semibold tracking-wide uppercase opacity-75">
              Season
            </span>
            <span className="text-sm leading-tight font-bold">All</span>
            <span className="text-[10px] font-semibold opacity-80">
              {dateRibbon.allCount}
            </span>
          </Button>

          {dateRibbon.days.map((bucket) => {
            const isSelected =
              day === bucket.key || (!day && when === "today" && bucket.isToday)
            const dotCount = Math.min(bucket.count, 4)

            return (
              <Button
                key={bucket.key}
                type="button"
                variant={isSelected ? "default" : "secondary"}
                aria-pressed={isSelected}
                aria-label={`${bucket.isToday ? "Today" : bucket.weekday} ${bucket.dayNum}, ${bucket.count} ${bucket.count === 1 ? "event" : "events"}`}
                className="h-auto min-w-[3.4rem] shrink-0 flex-col gap-0.5 rounded-xl border border-border/70 px-2.5 py-1.5 font-heading shadow-xs"
                onClick={() =>
                  updateParams({
                    day: isSelected ? null : bucket.key,
                    when: null,
                  })
                }
              >
                <span className="text-[10px] font-semibold tracking-wide uppercase opacity-75">
                  {bucket.isToday ? "Today" : bucket.weekday}
                </span>
                <span className="text-sm leading-tight font-bold">
                  {bucket.dayNum}
                </span>
                <span
                  aria-hidden="true"
                  className="flex items-center gap-0.5 text-[10px] font-semibold opacity-85"
                >
                  {Array.from({ length: dotCount }).map((_, idx) => (
                    <span
                      key={idx}
                      className={
                        isSelected
                          ? "size-1 rounded-full bg-primary-foreground"
                          : "size-1 rounded-full bg-primary"
                      }
                    />
                  ))}
                  <span className="ml-0.5">{bucket.count}</span>
                </span>
              </Button>
            )
          })}

          {dateRibbon.nextWeek.count > 0 && (
            <Button
              type="button"
              variant={isNextWeekActive ? "default" : "secondary"}
              aria-pressed={isNextWeekActive}
              className="h-auto shrink-0 flex-col gap-0.5 rounded-xl border border-border/70 px-3 py-1.5 font-heading shadow-xs"
              onClick={() =>
                updateParams({
                  when: isNextWeekActive ? null : "next-week",
                  day: null,
                })
              }
            >
              <span className="text-[10px] font-semibold tracking-wide uppercase opacity-75">
                {dateRibbon.nextWeek.rangeLabel}
              </span>
              <span className="text-sm leading-tight font-bold">Next wk</span>
              <span className="text-[10px] font-semibold opacity-80">
                {dateRibbon.nextWeek.count}{" "}
                {dateRibbon.nextWeek.count === 1 ? "event" : "events"}
              </span>
            </Button>
          )}

          {dateRibbon.later.count > 0 && (
            <Button
              type="button"
              variant={isLaterActive ? "default" : "secondary"}
              aria-pressed={isLaterActive}
              className="h-auto shrink-0 flex-col gap-0.5 rounded-xl border border-border/70 px-3 py-1.5 font-heading shadow-xs"
              onClick={() =>
                updateParams({
                  when: isLaterActive ? null : "later",
                  day: null,
                })
              }
            >
              <span className="text-[10px] font-semibold tracking-wide uppercase opacity-75">
                Later
              </span>
              <span className="text-sm leading-tight font-bold">
                {dateRibbon.later.rangeLabel}
              </span>
              <span className="text-[10px] font-semibold opacity-80">
                {dateRibbon.later.count}{" "}
                {dateRibbon.later.count === 1 ? "event" : "events"}
              </span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
