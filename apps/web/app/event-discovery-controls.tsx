"use client"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type {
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
  price: EventPriceFilter
  mappedCount: number
}

const activeItemClass =
  "aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:shadow-xs"

export function EventDiscoveryControls({
  view,
  when,
  price,
  mappedCount,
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

  return (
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

      <div
        role="group"
        aria-label="Quick filters"
        className="flex flex-wrap items-center gap-1.5"
      >
        <ToggleGroup
          aria-label="Event timeframe"
          size="sm"
          value={[when]}
          className="rounded-lg border border-border/70 bg-card/90 p-0.5 shadow-xs backdrop-blur-sm"
          onValueChange={([next]) => {
            if (!next) return
            updateParams({ when: next === "all" ? null : next })
          }}
        >
          <ToggleGroupItem
            value="all"
            className={`rounded-md font-heading ${activeItemClass}`}
          >
            All
          </ToggleGroupItem>
          <ToggleGroupItem
            value="today"
            className={`rounded-md font-heading ${activeItemClass}`}
          >
            Today
          </ToggleGroupItem>
          <ToggleGroupItem
            value="week"
            className={`rounded-md font-heading ${activeItemClass}`}
          >
            This week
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
    </div>
  )
}
