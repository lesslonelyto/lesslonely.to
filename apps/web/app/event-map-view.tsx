"use client"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Item, ItemContent, ItemGroup } from "@/components/ui/item"
import {
  TORONTO_CENTER,
  directionsUrl,
  formatDistanceKm,
  formatVenueAddress,
  groupEventsByVenue,
  haversineKm,
  type MapEvent,
  type VenueCluster,
} from "@/lib/event-map"
import { formatRelativeEventTime, torontoDateTime } from "@/lib/toronto"
import {
  Cancel01Icon,
  Compass01Icon,
  Gps01Icon,
  ListViewIcon,
  MapsIcon,
  Navigation03Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  type StyleSpecification,
} from "maplibre-gl"
import { useTheme } from "next-themes"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { EventItem } from "./event-item"

const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/liberty"
const DARK_STYLE =
  "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json"

/** Self-contained OpenStreetMap raster fallback if vector styles are blocked. */
const RASTER_FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "&copy; OpenStreetMap contributors",
    },
  },
  layers: [
    {
      id: "osm-tiles",
      type: "raster",
      source: "osm",
      minzoom: 0,
      maxzoom: 19,
    },
  ],
}

type UserCoords = { lat: number; lon: number }

type EventMapViewProps = {
  events: MapEvent[]
  unmappedCount: number
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

function formatVenueDayHeader(iso: string | null): string {
  if (!iso) return "Date to be announced"
  const dt = torontoDateTime(new Date(iso))
  return dt.toFormat("ccc, MMM d")
}

function formatVenueListTiming(
  startsAtIso: string | null,
  endsAtIso?: string | null
): string {
  if (!startsAtIso) return "Date TBA"
  const start = new Date(startsAtIso)
  const end = endsAtIso ? new Date(endsAtIso) : null
  const relative = formatRelativeEventTime(start, { endsAt: end })
  const time = torontoDateTime(start).toFormat("h:mm a", { locale: "en-US" })
  if (relative) return `${relative} · ${time}`
  return `${torontoDateTime(start).toFormat("ccc, MMM d")} · ${time}`
}

export function EventMapView({ events, unmappedCount }: EventMapViewProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { resolvedTheme } = useTheme()

  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const markersRef = useRef<Map<string, { marker: Marker; el: HTMLElement }>>(
    new Map()
  )
  const userMarkerRef = useRef<Marker | null>(null)
  const currentStyleRef = useRef<string | null>(null)
  const usedFallbackRef = useRef(false)

  const [mapInstanceId, setMapInstanceId] = useState(0)
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null)
  const [userCoords, setUserCoords] = useState<UserCoords | null>(null)
  const [locating, setLocating] = useState(false)
  const [locationError, setLocationError] = useState<string | null>(null)

  const hasEvents = events.length > 0
  const venues = useMemo(() => groupEventsByVenue(events), [events])

  const sortedVenues = useMemo(() => {
    if (!userCoords) return venues
    return [...venues].sort(
      (a, b) =>
        haversineKm(userCoords, { lat: a.lat, lon: a.lon }) -
        haversineKm(userCoords, { lat: b.lat, lon: b.lon })
    )
  }, [venues, userCoords])

  const activeVenueId =
    selectedVenueId && venues.some((v) => v.id === selectedVenueId)
      ? selectedVenueId
      : null

  const selectedVenue: VenueCluster | null = useMemo(
    () => venues.find((v) => v.id === activeVenueId) ?? null,
    [venues, activeVenueId]
  )
  const selectedVenueAddress = selectedVenue
    ? formatVenueAddress(selectedVenue.venueName, selectedVenue.address)
    : null

  const fitVenues = useCallback(
    (targetVenues: VenueCluster[], includeUser?: UserCoords | null) => {
      const map = mapRef.current
      if (!map) return
      const duration = prefersReducedMotion() ? 0 : 450

      if (targetVenues.length === 0 && !includeUser) {
        map.easeTo({ center: [...TORONTO_CENTER], zoom: 11.5, duration })
        return
      }

      if (targetVenues.length === 1 && !includeUser) {
        const [only] = targetVenues
        map.easeTo({ center: [only.lon, only.lat], zoom: 14.5, duration })
        return
      }

      const bounds = new LngLatBounds()
      for (const venue of targetVenues) {
        bounds.extend([venue.lon, venue.lat])
      }
      if (includeUser) {
        bounds.extend([includeUser.lon, includeUser.lat])
      }
      map.fitBounds(bounds, {
        padding: { top: 56, right: 40, bottom: 72, left: 40 },
        maxZoom: 15,
        duration,
      })
    },
    []
  )

  const focusVenue = useCallback((venue: VenueCluster) => {
    setSelectedVenueId(venue.id)
    const map = mapRef.current
    if (!map) return
    map.easeTo({
      center: [venue.lon, venue.lat],
      zoom: Math.max(map.getZoom(), 14),
      duration: prefersReducedMotion() ? 0 : 400,
    })
  }, [])

  // Initialize MapLibre whenever the map container is mounted (handles 0 -> N filter transitions).
  useEffect(() => {
    if (!hasEvents) return
    const container = mapContainerRef.current
    if (!container || mapRef.current) return

    const initialStyle = resolvedTheme === "dark" ? DARK_STYLE : LIGHT_STYLE
    currentStyleRef.current = initialStyle
    usedFallbackRef.current = false

    const map = new MapLibreMap({
      container,
      style: initialStyle,
      center: [...TORONTO_CENTER],
      zoom: 11.5,
      attributionControl: false,
      pitchWithRotate: false,
      dragRotate: false,
    })
    map.addControl(new AttributionControl({ compact: true }))
    map.on("load", () => {
      map.resize()
    })
    map.on("error", () => {
      if (!usedFallbackRef.current) {
        usedFallbackRef.current = true
        currentStyleRef.current = "fallback-raster"
        map.setStyle(RASTER_FALLBACK_STYLE)
      }
    })
    map.on("click", (event) => {
      const target = event.originalEvent.target as HTMLElement | null
      if (!target?.closest(".ll-map-pin")) {
        setSelectedVenueId(null)
      }
    })

    const resizeObserver = new ResizeObserver(() => {
      map.resize()
    })
    resizeObserver.observe(container)

    mapRef.current = map
    setMapInstanceId((n) => n + 1)
    const markers = markersRef.current

    return () => {
      resizeObserver.disconnect()
      for (const { marker } of markers.values()) marker.remove()
      markers.clear()
      userMarkerRef.current?.remove()
      userMarkerRef.current = null
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasEvents])

  // Swap basemap style if theme toggles between light and dark.
  useEffect(() => {
    const map = mapRef.current
    if (!map || usedFallbackRef.current) return
    const nextStyle = resolvedTheme === "dark" ? DARK_STYLE : LIGHT_STYLE
    if (currentStyleRef.current !== nextStyle) {
      currentStyleRef.current = nextStyle
      map.setStyle(nextStyle)
    }
  }, [resolvedTheme, mapInstanceId])

  // Sync venue markers whenever map initializes or filtered venues change.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    for (const { marker } of markersRef.current.values()) marker.remove()
    markersRef.current.clear()

    for (const venue of venues) {
      const el = document.createElement("button")
      el.type = "button"
      el.className = "ll-map-pin"
      el.textContent = String(venue.events.length)
      el.setAttribute(
        "aria-label",
        `${venue.venueName} — ${venue.events.length} upcoming ${
          venue.events.length === 1 ? "event" : "events"
        }`
      )
      el.addEventListener("click", (e) => {
        e.stopPropagation()
        focusVenue(venue)
      })

      const marker = new Marker({ element: el })
        .setLngLat([venue.lon, venue.lat])
        .addTo(map)
      markersRef.current.set(venue.id, { marker, el })
    }

    fitVenues(venues)
  }, [venues, mapInstanceId, focusVenue, fitVenues])

  // Update selected highlight attribute without rebuilding markers.
  useEffect(() => {
    for (const [id, { el, marker }] of markersRef.current.entries()) {
      const isSelected = id === activeVenueId
      el.dataset.selected = isSelected ? "true" : "false"
      marker.getElement().style.zIndex = isSelected ? "20" : "1"
    }
  }, [activeVenueId, venues, mapInstanceId])

  // Render opt-in user location dot when requested.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    userMarkerRef.current?.remove()
    userMarkerRef.current = null

    if (!userCoords) return
    const dot = document.createElement("div")
    dot.className = "ll-map-user-dot"
    dot.setAttribute("aria-label", "Your location")
    userMarkerRef.current = new Marker({ element: dot })
      .setLngLat([userCoords.lon, userCoords.lat])
      .addTo(map)
  }, [userCoords, mapInstanceId])

  function handleNearMe() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationError("Location is not supported in this browser.")
      return
    }
    setLocating(true)
    setLocationError(null)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        }
        setUserCoords(coords)
        setLocating(false)

        if (venues.length > 0) {
          const nearest = [...venues].sort(
            (a, b) =>
              haversineKm(coords, { lat: a.lat, lon: a.lon }) -
              haversineKm(coords, { lat: b.lat, lon: b.lon })
          )[0]
          fitVenues([nearest], coords)
          setSelectedVenueId(nearest.id)
        } else {
          fitVenues([], coords)
        }
      },
      () => {
        setLocating(false)
        setLocationError(
          "Could not access your location. Allow location permission or browse venues below."
        )
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 }
    )
  }

  function switchToListView() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("view")
    const query = params.toString()
    router.push(query ? `/?${query}` : "/", { scroll: false })
  }

  if (!hasEvents) {
    return (
      <Empty className="border bg-card/85 backdrop-blur-sm">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HugeiconsIcon icon={MapsIcon} aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No mapped events match these filters.</EmptyTitle>
          {unmappedCount > 0 && (
            <EmptyDescription>
              {unmappedCount} matching{" "}
              {unmappedCount === 1 ? "event has" : "events have"} no map pin yet
              (online or location TBA).
            </EmptyDescription>
          )}
        </EmptyHeader>
        {unmappedCount > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="font-heading font-medium"
            onClick={switchToListView}
          >
            <HugeiconsIcon
              icon={ListViewIcon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Show in List view
          </Button>
        )}
      </Empty>
    )
  }

  return (
    <section aria-label="Toronto event map" className="flex flex-col gap-4">
      <div className="relative h-[min(60dvh,26rem)] w-full overflow-hidden rounded-2xl border border-border bg-card shadow-sm sm:h-[26rem]">
        <div ref={mapContainerRef} className="size-full" />

        {/* Top-right floating map controls */}
        <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={locating}
            className="border border-border bg-card/90 font-heading font-medium shadow-sm backdrop-blur-sm"
            onClick={handleNearMe}
          >
            <HugeiconsIcon
              icon={Gps01Icon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {locating ? "Locating…" : "Near me"}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="secondary"
            aria-label="Fit all Toronto venues"
            className="border border-border bg-card/90 shadow-sm backdrop-blur-sm"
            onClick={() => {
              setSelectedVenueId(null)
              fitVenues(venues)
            }}
          >
            <HugeiconsIcon icon={Compass01Icon} aria-hidden="true" />
          </Button>
        </div>

        {/* Bottom frosted quick-action bar when a venue pin is selected */}
        {selectedVenue && (
          <div className="absolute right-3 bottom-3 left-3 z-10 rounded-xl border border-border bg-card/95 p-3 shadow-md backdrop-blur-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-heading text-sm font-semibold text-card-foreground">
                  {selectedVenue.venueName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {selectedVenue.events.length}{" "}
                  {selectedVenue.events.length === 1 ? "event" : "events"}
                  {userCoords
                    ? ` · ${formatDistanceKm(
                        haversineKm(userCoords, {
                          lat: selectedVenue.lat,
                          lon: selectedVenue.lon,
                        })
                      )}`
                    : ""}
                  {selectedVenueAddress ? ` · ${selectedVenueAddress}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="xs"
                  variant="default"
                  nativeButton={false}
                  role="link"
                  className="font-heading font-medium"
                  render={
                    <a
                      href={directionsUrl({
                        lat: selectedVenue.lat,
                        lon: selectedVenue.lon,
                        name: selectedVenue.venueName,
                        address: selectedVenue.address,
                      })}
                      target="_blank"
                      rel="noopener"
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Navigation03Icon}
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  Directions
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear selected venue"
                  onClick={() => setSelectedVenueId(null)}
                >
                  <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {locationError && (
        <p role="status" className="text-xs text-muted-foreground">
          {locationError}
        </p>
      )}

      {/* Selected venue full events panel */}
      {selectedVenue ? (
        <Card className="bg-card/95 backdrop-blur-sm">
          <CardHeader className="gap-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="font-heading text-lg">
                  <h2>{selectedVenue.venueName}</h2>
                </CardTitle>
                {selectedVenueAddress && (
                  <CardDescription className="mt-0.5">
                    {selectedVenueAddress}
                  </CardDescription>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="shrink-0 font-heading font-medium"
                onClick={() => setSelectedVenueId(null)}
              >
                All venues
              </Button>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ItemGroup
              aria-label={`Events at ${selectedVenue.venueName}`}
              className="gap-3"
            >
              {selectedVenue.events.map((event) => (
                <div key={event.notionId} role="listitem">
                  <p className="mb-1 font-heading text-xs font-medium text-muted-foreground">
                    {formatVenueDayHeader(event.startsAtIso)}
                  </p>
                  <EventItem
                    event={{
                      name: event.name,
                      description: event.description,
                      startsAt: event.startsAtIso
                        ? new Date(event.startsAtIso)
                        : null,
                      endsAt: event.endsAtIso
                        ? new Date(event.endsAtIso)
                        : null,
                      coverImageUrls: event.coverImageUrls,
                      priceMin: event.priceMin,
                      priceMax: event.priceMax,
                      categories: event.categories,
                    }}
                    url={event.url}
                  />
                  {event.hosts.length > 0 && (
                    <Item className="py-2">
                      <ItemContent className="flex-row flex-wrap items-center gap-2 text-sm">
                        <span className="font-heading">Hosted by:</span>
                        {event.hosts.map((host) => (
                          <Button
                            key={host.notionId}
                            variant="secondary"
                            size="xs"
                            nativeButton={false}
                            role="link"
                            className="bg-muted/50 font-heading font-medium"
                            render={<Link href={`/hosts/${host.notionId}`} />}
                          >
                            {host.name}
                          </Button>
                        ))}
                      </ItemContent>
                    </Item>
                  )}
                </div>
              ))}
            </ItemGroup>
          </CardContent>
        </Card>
      ) : (
        /* Accessible venue browse list when no single pin is selected */
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <h2 className="font-heading text-sm font-semibold text-foreground">
              {events.length} {events.length === 1 ? "event" : "events"} across{" "}
              {venues.length} {venues.length === 1 ? "venue" : "venues"}
              {userCoords ? " (sorted nearest)" : ""}
            </h2>
            {unmappedCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="font-heading font-medium"
                onClick={switchToListView}
              >
                +{unmappedCount} online/TBA in List
              </Button>
            )}
          </div>

          <div className="flex flex-col gap-2" role="list" aria-label="Venues">
            {sortedVenues.map((venue) => {
              const nextEvent = venue.events[0]
              const distanceLabel = userCoords
                ? formatDistanceKm(
                    haversineKm(userCoords, { lat: venue.lat, lon: venue.lon })
                  )
                : null

              return (
                <Card
                  key={venue.id}
                  role="listitem"
                  size="sm"
                  className="bg-card/90 backdrop-blur-sm"
                >
                  <CardContent className="flex items-center justify-between gap-3 py-1">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-heading text-sm font-semibold text-card-foreground">
                        {venue.venueName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {nextEvent
                          ? `${nextEvent.name} · ${formatVenueListTiming(nextEvent.startsAtIso, nextEvent.endsAtIso)}`
                          : (venue.address ?? "Toronto")}
                      </p>
                      {distanceLabel && (
                        <p className="mt-0.5 text-xs font-medium text-primary">
                          {distanceLabel}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge className="bg-secondary font-heading font-medium text-secondary-foreground">
                        {venue.events.length}
                      </Badge>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="font-heading font-medium"
                        onClick={() => focusVenue(venue)}
                      >
                        Show
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
