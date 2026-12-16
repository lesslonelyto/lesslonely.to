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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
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
  appleMapsDirectionsUrl,
  detectDirectionsPlatform,
  directionsUrl,
  formatDistanceKm,
  formatVenueAddress,
  formatVenueDateSpan,
  googleMapsDirectionsUrl,
  groupEventsByVenue,
  groupVenueEventsBySeries,
  haversineKm,
  type MapDirectionsPlatform,
  type MapEvent,
  type VenueCluster,
} from "@/lib/event-map"
import {
  formatRelativeEventTime,
  torontoDateTime,
  torontoStartOfDay,
} from "@/lib/toronto"
import {
  Cancel01Icon,
  Compass01Icon,
  Gps01Icon,
  ListViewIcon,
  MapsIcon,
  Navigation03Icon,
  RepeatIcon,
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
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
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

import {
  getCachedUserCoords,
  getGrantedUserCoords,
  setCachedUserCoords,
  subscribeUserCoords,
  type UserCoords,
} from "@/lib/user-location"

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

function formatSeriesPillDate(iso: string | null): string {
  if (!iso) return "TBA"
  const today = torontoStartOfDay()
  const dt = torontoDateTime(new Date(iso))
  if (dt.hasSame(today, "day")) return "Today"
  if (dt.hasSame(today.plus({ days: 1 }), "day")) return "Tomorrow"
  return dt.toFormat("MMM d")
}

function createRepeatPinIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("class", "ll-map-pin-icon")
  for (const [tag, attrs] of RepeatIcon) {
    if (tag !== "path" || typeof attrs.d !== "string") continue
    const path = document.createElementNS(ns, "path")
    path.setAttribute("d", attrs.d)
    path.setAttribute("stroke", "currentColor")
    path.setAttribute("stroke-width", "2")
    path.setAttribute("stroke-linecap", "round")
    path.setAttribute("stroke-linejoin", "round")
    svg.appendChild(path)
  }
  return svg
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

const subscribeNoop = () => () => {}

function getClientPlatform(): MapDirectionsPlatform {
  return detectDirectionsPlatform(navigator.userAgent, navigator.maxTouchPoints)
}

function getServerPlatform(): MapDirectionsPlatform {
  return "desktop"
}

export function EventMapView({ events, unmappedCount }: EventMapViewProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { resolvedTheme } = useTheme()
  const platform = useSyncExternalStore(
    subscribeNoop,
    getClientPlatform,
    getServerPlatform
  )
  const openMapInNewTab = platform === "desktop"
  const [directionsOpen, setDirectionsOpen] = useState(false)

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
  const [selectedSeriesDate, setSelectedSeriesDate] = useState<
    Record<string, string>
  >({})
  const [userCoords, setUserCoords] = useState<UserCoords | null>(() =>
    getCachedUserCoords()
  )
  const [locating, setLocating] = useState(false)
  const [locationError, setLocationError] = useState<string | null>(null)

  useEffect(() => {
    const unsubscribe = subscribeUserCoords(setUserCoords)
    void getGrantedUserCoords().then((coords) => {
      if (coords) setUserCoords(coords)
    })
    return unsubscribe
  }, [])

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
  const selectedVenueGroups = useMemo(
    () => (selectedVenue ? groupVenueEventsBySeries(selectedVenue.events) : []),
    [selectedVenue]
  )
  const selectedVenueSpan = useMemo(
    () => (selectedVenue ? formatVenueDateSpan(selectedVenue.events) : null),
    [selectedVenue]
  )
  const hasRecurringPin = useMemo(
    () => venues.some((venue) => venue.isRecurringSeriesOnly),
    [venues]
  )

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
      if (venue.isRecurringSeriesOnly) {
        el.dataset.recurring = "true"
        el.appendChild(createRepeatPinIcon())
        const count = document.createElement("span")
        count.textContent = String(venue.events.length)
        el.appendChild(count)
        el.setAttribute(
          "aria-label",
          `${venue.venueName} — recurring series with ${venue.events.length} upcoming dates`
        )
      } else {
        el.textContent = String(venue.events.length)
        el.setAttribute(
          "aria-label",
          `${venue.venueName} — ${venue.events.length} upcoming ${
            venue.events.length === 1 ? "event" : "events"
          }`
        )
      }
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
        setCachedUserCoords(coords)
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
      <div className="relative h-[min(46dvh,21rem)] w-full overflow-hidden rounded-2xl border border-border bg-card shadow-sm sm:h-[26rem]">
        <div ref={mapContainerRef} className="size-full" />

        {/* Top-left compact legend when recurring-series pins are visible */}
        {hasRecurringPin && (
          <div
            aria-label="Map pin legend"
            className="pointer-events-none absolute top-3 left-3 z-10 flex items-center gap-2 rounded-full border border-border bg-card/90 px-2.5 py-1 font-heading text-xs font-medium text-card-foreground shadow-sm backdrop-blur-sm"
          >
            <span className="inline-flex items-center gap-1">
              <HugeiconsIcon
                icon={RepeatIcon}
                className="size-3 text-primary"
                aria-hidden="true"
              />
              Series
            </span>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <span className="size-2 rounded-full bg-primary" />
              Events
            </span>
          </div>
        )}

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
                  {selectedVenue.isRecurringSeriesOnly
                    ? `${selectedVenue.events.length} dates${selectedVenueSpan ? ` (${selectedVenueSpan})` : ""}`
                    : `${selectedVenue.events.length} ${selectedVenue.events.length === 1 ? "event" : "events"}${selectedVenueSpan ? ` (${selectedVenueSpan})` : ""}`}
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
                {platform === "ios" ? (
                  <Dialog
                    open={directionsOpen}
                    onOpenChange={setDirectionsOpen}
                  >
                    <DialogTrigger
                      render={
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          className="font-heading font-medium"
                        />
                      }
                    >
                      <HugeiconsIcon
                        icon={Navigation03Icon}
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Directions
                    </DialogTrigger>
                    <DialogContent className="max-w-xs gap-4 overflow-hidden rounded-2xl p-5">
                      <DialogHeader className="min-w-0 pr-6">
                        <DialogTitle>Open directions</DialogTitle>
                        <DialogDescription className="line-clamp-2">
                          {selectedVenue.venueName}
                          {selectedVenueAddress
                            ? ` · ${selectedVenueAddress}`
                            : ""}
                        </DialogDescription>
                      </DialogHeader>
                      <div className="flex flex-col gap-2">
                        <Button
                          size="default"
                          variant="default"
                          nativeButton={false}
                          role="link"
                          className="w-full justify-start font-heading font-medium"
                          onClick={() => setDirectionsOpen(false)}
                          render={
                            <a
                              href={appleMapsDirectionsUrl({
                                lat: selectedVenue.lat,
                                lon: selectedVenue.lon,
                                name: selectedVenue.venueName,
                                address: selectedVenue.address,
                              })}
                            />
                          }
                        >
                          <HugeiconsIcon
                            icon={Navigation03Icon}
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                          Apple Maps
                        </Button>
                        <Button
                          size="default"
                          variant="secondary"
                          nativeButton={false}
                          role="link"
                          className="w-full justify-start font-heading font-medium"
                          onClick={() => setDirectionsOpen(false)}
                          render={
                            <a
                              href={googleMapsDirectionsUrl({
                                lat: selectedVenue.lat,
                                lon: selectedVenue.lon,
                                name: selectedVenue.venueName,
                                address: selectedVenue.address,
                              })}
                            />
                          }
                        >
                          <HugeiconsIcon
                            icon={MapsIcon}
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                          Google Maps
                        </Button>
                      </div>
                    </DialogContent>
                  </Dialog>
                ) : (
                  <Button
                    size="xs"
                    variant="default"
                    nativeButton={false}
                    role="link"
                    className="font-heading font-medium"
                    render={
                      <a
                        href={directionsUrl(
                          {
                            lat: selectedVenue.lat,
                            lon: selectedVenue.lon,
                            name: selectedVenue.venueName,
                            address: selectedVenue.address,
                          },
                          platform
                        )}
                        target={openMapInNewTab ? "_blank" : undefined}
                        rel={openMapInNewTab ? "noopener" : undefined}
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
                )}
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
              {selectedVenueGroups.map((group) => {
                const selectedId = selectedSeriesDate[group.key]
                const activeEvent =
                  (selectedId
                    ? group.events.find((e) => e.notionId === selectedId)
                    : null) ?? group.events[0]

                return (
                  <div
                    key={group.key}
                    role="listitem"
                    className="flex flex-col gap-2"
                  >
                    {group.isRecurring ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge className="gap-1 bg-secondary font-heading font-medium text-secondary-foreground">
                            <HugeiconsIcon
                              icon={RepeatIcon}
                              className="size-3"
                              aria-hidden="true"
                            />
                            Recurring series · {group.events.length} dates
                          </Badge>
                          <span className="font-heading text-xs font-medium text-muted-foreground">
                            {formatVenueDayHeader(activeEvent.startsAtIso)}
                          </span>
                        </div>
                        <div
                          role="group"
                          aria-label={`Upcoming dates for ${group.seriesName ?? activeEvent.name}`}
                          className="ll-ribbon-scroll flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5"
                        >
                          {group.events.map((occurrence) => {
                            const isPicked =
                              occurrence.notionId === activeEvent.notionId
                            return (
                              <Button
                                key={occurrence.notionId}
                                type="button"
                                size="xs"
                                variant={isPicked ? "default" : "outline"}
                                aria-pressed={isPicked}
                                className="shrink-0 rounded-full font-heading font-medium"
                                onClick={() =>
                                  setSelectedSeriesDate((prev) => ({
                                    ...prev,
                                    [group.key]: occurrence.notionId,
                                  }))
                                }
                              >
                                {formatSeriesPillDate(occurrence.startsAtIso)}
                              </Button>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <p className="font-heading text-xs font-medium text-muted-foreground">
                        {formatVenueDayHeader(activeEvent.startsAtIso)}
                      </p>
                    )}

                    <EventItem
                      event={{
                        name: activeEvent.name,
                        description: activeEvent.description,
                        startsAt: activeEvent.startsAtIso
                          ? new Date(activeEvent.startsAtIso)
                          : null,
                        endsAt: activeEvent.endsAtIso
                          ? new Date(activeEvent.endsAtIso)
                          : null,
                        coverImageUrls: activeEvent.coverImageUrls,
                        priceMin: activeEvent.priceMin,
                        priceMax: activeEvent.priceMax,
                        categories: activeEvent.categories,
                      }}
                      url={activeEvent.url}
                    />
                    {activeEvent.hosts.length > 0 && (
                      <Item className="py-1 pr-0">
                        <ItemContent className="min-w-0 flex-row items-center gap-2 text-sm">
                          <span className="shrink-0 font-heading whitespace-nowrap">
                            Hosted by:
                          </span>
                          <div className="no-scrollbar flex min-w-0 flex-1 scroll-fade-r items-center gap-1.5 overflow-x-auto py-0.5 pr-4 scroll-fade-4">
                            {activeEvent.hosts.map((host) => (
                              <Button
                                key={host.notionId}
                                variant="secondary"
                                size="xs"
                                nativeButton={false}
                                role="link"
                                className="shrink-0 bg-muted/50 font-heading font-medium whitespace-nowrap"
                                render={
                                  <Link href={`/hosts/${host.notionId}`} />
                                }
                              >
                                {host.name}
                              </Button>
                            ))}
                          </div>
                        </ItemContent>
                      </Item>
                    )}
                  </div>
                )
              })}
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
                      <Badge className="gap-1 bg-secondary font-heading font-medium text-secondary-foreground">
                        {venue.isRecurringSeriesOnly && (
                          <HugeiconsIcon
                            icon={RepeatIcon}
                            className="size-3 text-primary"
                            aria-hidden="true"
                          />
                        )}
                        {venue.isRecurringSeriesOnly
                          ? `${venue.events.length} dates`
                          : venue.events.length}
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
