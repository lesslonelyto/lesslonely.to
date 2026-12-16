"use client"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type {
  DateRibbonSummary,
  EventPriceFilter,
  EventViewMode,
  EventWhenFilter,
} from "@/lib/event-map"
import {
  Calendar03Icon,
  ListViewIcon,
  MapsIcon,
  Ticket01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { SearchDialog } from "./search-dialog"

type EventDiscoveryControlsProps = {
  view: EventViewMode
  when: EventWhenFilter
  day: string | null
  price: EventPriceFilter
  query: string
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
  query,
  mappedCount,
  dateRibbon,
}: EventDiscoveryControlsProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [datesOpen, setDatesOpen] = useState(false)
  const dateStripRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const strip = dateStripRef.current
    const selected = strip?.querySelector('[aria-pressed="true"]')
    if (!strip || !selected) return

    const viewport = strip.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < viewport.left || item.right > viewport.right) {
      strip.scrollBy({
        left: item.left - viewport.left - (viewport.width - item.width) / 2,
      })
    }
  }, [day, when])

  function updateParams(updates: Record<string, string | null>) {
    const currentQuery = searchParams.toString()
    const params = new URLSearchParams(currentQuery)
    for (const [key, value] of Object.entries(updates)) {
      if (value === null) params.delete(key)
      else params.set(key, value)
    }
    params.delete("page")
    const nextQuery = params.toString()
    if (nextQuery !== currentQuery) {
      router.push(nextQuery ? `/?${nextQuery}` : "/", { scroll: false })
    }
  }

  const isAllActive = !day && when === "all"
  const isNextWeekActive = !day && when === "next-week"
  const isLaterActive = !day && when === "later"
  const totalDateSlots =
    1 +
    dateRibbon.days.length +
    (dateRibbon.nextWeek.count > 0 ? 1 : 0) +
    (dateRibbon.later.count > 0 ? 1 : 0)
  const showMobileDatePicker = totalDateSlots > 5
  const showDateRibbon =
    dateRibbon.allCount > 0 || Boolean(day) || when !== "all"

  function renderDateButtons(options?: {
    inDialog?: boolean
    onPick?: () => void
  }) {
    const inDialog = options?.inDialog ?? false
    const onPick = options?.onPick
    const itemClass = (active: boolean) =>
      inDialog
        ? "h-auto min-w-[3.5rem] shrink-0 flex-col gap-0 rounded-xl border border-border/70 px-2.5 py-1.5 font-heading shadow-xs"
        : `h-auto ${
            showMobileDatePicker ? "basis-1/5 shrink-0 snap-start" : "flex-1"
          } flex-col gap-0 rounded-lg px-1 py-1 font-heading transition-colors sm:basis-auto sm:flex-1 sm:px-1.5 ${
            active
              ? "shadow-xs"
              : "bg-transparent text-foreground hover:bg-muted/70"
          }`

    return (
      <>
        <Button
          type="button"
          variant={isAllActive ? "default" : inDialog ? "secondary" : "ghost"}
          aria-pressed={isAllActive}
          className={itemClass(isAllActive)}
          onClick={() => {
            updateParams({ when: null, day: null })
            onPick?.()
          }}
        >
          <span className="text-xs leading-tight font-bold whitespace-nowrap">
            All
          </span>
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
              variant={
                isSelected ? "default" : inDialog ? "secondary" : "ghost"
              }
              aria-pressed={isSelected}
              aria-label={`${bucket.isToday ? "Today" : bucket.weekday} ${bucket.dayNum}, ${bucket.count} ${bucket.count === 1 ? "event" : "events"}`}
              className={itemClass(isSelected)}
              onClick={() => {
                updateParams({
                  day: isSelected ? null : bucket.key,
                  when: null,
                })
                onPick?.()
              }}
            >
              <span className="text-xs leading-tight font-bold whitespace-nowrap">
                {bucket.isToday
                  ? "Today"
                  : `${bucket.weekday} ${bucket.dayNum}`}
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
            variant={
              isNextWeekActive ? "default" : inDialog ? "secondary" : "ghost"
            }
            aria-pressed={isNextWeekActive}
            aria-label={`Next week, ${dateRibbon.nextWeek.rangeLabel}, ${dateRibbon.nextWeek.count} events`}
            className={itemClass(isNextWeekActive)}
            onClick={() => {
              updateParams({
                when: isNextWeekActive ? null : "next-week",
                day: null,
              })
              onPick?.()
            }}
          >
            <span className="text-xs leading-tight font-bold whitespace-nowrap">
              Next wk
            </span>
            <span className="text-[10px] font-semibold whitespace-nowrap opacity-80">
              {inDialog
                ? `${dateRibbon.nextWeek.rangeLabel} · ${dateRibbon.nextWeek.count}`
                : dateRibbon.nextWeek.count}
            </span>
          </Button>
        )}

        {dateRibbon.later.count > 0 && (
          <Button
            type="button"
            variant={
              isLaterActive ? "default" : inDialog ? "secondary" : "ghost"
            }
            aria-pressed={isLaterActive}
            aria-label={`Later, ${dateRibbon.later.rangeLabel}, ${dateRibbon.later.count} events`}
            className={itemClass(isLaterActive)}
            onClick={() => {
              updateParams({
                when: isLaterActive ? null : "later",
                day: null,
              })
              onPick?.()
            }}
          >
            <span className="text-xs leading-tight font-bold whitespace-nowrap">
              {inDialog ? dateRibbon.later.rangeLabel : "Later"}
            </span>
            <span className="text-[10px] font-semibold whitespace-nowrap opacity-80">
              {inDialog
                ? `${dateRibbon.later.count} later`
                : dateRibbon.later.count}
            </span>
          </Button>
        )}
      </>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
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

        <div className="flex items-center gap-1.5">
          <SearchDialog
            basePath="/"
            initialQuery={query}
            scope="all"
            placeholder="Search events, venues, hosts, or topics…"
          />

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
      </div>

      {showDateRibbon && (
        <Dialog open={datesOpen} onOpenChange={setDatesOpen}>
          <div className="flex min-w-0 items-center rounded-xl border border-border/70 bg-card/85 p-1 shadow-xs backdrop-blur-sm">
            <div
              ref={dateStripRef}
              role="group"
              aria-label="Browse events by date"
              className="no-scrollbar flex min-w-0 flex-1 snap-x snap-mandatory items-stretch overflow-x-auto sm:gap-0.5 sm:overflow-visible"
            >
              {renderDateButtons()}
            </div>
            {showMobileDatePicker && (
              <div className="ml-1 flex shrink-0 items-center border-l border-border/60 pl-1 sm:hidden">
                <DialogTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="See all dates"
                      className="rounded-lg text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Calendar03Icon}
                    className="size-4"
                    aria-hidden="true"
                  />
                </DialogTrigger>
              </div>
            )}
          </div>
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>All dates</DialogTitle>
            </DialogHeader>
            <div
              role="group"
              aria-label="All dates"
              className="flex flex-wrap items-stretch gap-2"
            >
              {renderDateButtons({
                inDialog: true,
                onPick: () => setDatesOpen(false),
              })}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
