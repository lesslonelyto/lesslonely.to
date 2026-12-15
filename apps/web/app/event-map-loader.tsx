"use client"

import { Skeleton } from "@/components/ui/skeleton"
import type { MapEvent } from "@/lib/event-map"
import dynamic from "next/dynamic"

const LazyEventMapView = dynamic(
  () => import("./event-map-view").then((mod) => mod.EventMapView),
  {
    ssr: false,
    loading: () => (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-[min(60dvh,26rem)] w-full rounded-2xl sm:h-[26rem]" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    ),
  }
)

export function EventMapLoader({
  events,
  unmappedCount,
}: {
  events: MapEvent[]
  unmappedCount: number
}) {
  return <LazyEventMapView events={events} unmappedCount={unmappedCount} />
}
