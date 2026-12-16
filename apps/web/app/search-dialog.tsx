"use client"

import type { LiveSearchResponse } from "@/app/api/search/route"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { formatDistanceKm, haversineKm } from "@/lib/event-map"
import { buildHighlightSegments } from "@/lib/highlight"
import { withLumaSource } from "@/lib/luma-url"
import {
  getCachedUserCoords,
  getGrantedUserCoords,
  subscribeUserCoords,
  type UserCoords,
} from "@/lib/user-location"
import {
  ArrowRight01Icon,
  Calendar04Icon,
  Cancel01Icon,
  Gps01Icon,
  Search01Icon,
  UsersRoundIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"

type SearchDialogProps = {
  basePath: "/" | "/hosts"
  initialQuery: string
  scope?: "all" | "events" | "hosts"
  placeholder: string
}

const DEBOUNCE_MS = 140
const SUGGESTIONS = ["reading", "coffee", "walk", "improv", "Dupont"]

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = buildHighlightSegments(text, query)
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark
            key={index}
            className="rounded-xs bg-primary/15 px-0.5 font-semibold text-foreground"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      )}
    </>
  )
}

export function SearchDialog({
  basePath,
  initialQuery,
  scope = "all",
  placeholder,
}: SearchDialogProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(initialQuery)
  const [results, setResults] = useState<LiveSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [userCoords, setUserCoords] = useState<UserCoords | null>(() =>
    getCachedUserCoords()
  )

  useEffect(() => {
    const unsubscribe = subscribeUserCoords(setUserCoords)
    if (open) {
      void getGrantedUserCoords().then((coords) => {
        if (coords) setUserCoords(coords)
      })
    }
    return unsubscribe
  }, [open])

  // Global "/" or Cmd/Ctrl+K shortcut to open real-time search.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const isCmdK =
        (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k"
      const isSlash =
        event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey
      if (!isCmdK && !isSlash) return

      const target = event.target as HTMLElement | null
      if (
        isSlash &&
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      setDraft(initialQuery)
      setOpen(true)
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [initialQuery])

  // Fetch real-time Postgres fuzzy matches as the user types.
  useEffect(() => {
    if (!open) return
    const cleaned = draft.trim().replace(/\s+/g, " ")
    if (!cleaned) {
      return
    }

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(cleaned)}&scope=${scope}`,
          { signal: controller.signal }
        )
        if (!res.ok) return
        const data = (await res.json()) as LiveSearchResponse
        setResults(data)
      } catch (error) {
        if ((error as { name?: string })?.name !== "AbortError") {
          setResults(null)
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }, DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [draft, open, scope])

  function applyQueryToPage(rawValue: string) {
    const cleaned = rawValue.trim().replace(/\s+/g, " ")
    const currentQuery = searchParams.toString()
    const params = new URLSearchParams(currentQuery)
    if (cleaned) params.set("q", cleaned)
    else params.delete("q")
    params.delete("page")
    const nextQuery = params.toString()
    setOpen(false)
    if (nextQuery !== currentQuery) {
      router.push(nextQuery ? `${basePath}?${nextQuery}` : basePath, {
        scroll: false,
      })
    }
  }

  const trimmedDraft = draft.trim()
  const activeResults =
    trimmedDraft && results?.query.toLowerCase() === trimmedDraft.toLowerCase()
      ? results
      : trimmedDraft
        ? results
        : null
  const hasAnyHit = Boolean(
    activeResults &&
    (activeResults.events.length > 0 || activeResults.hosts.length > 0)
  )

  return (
    <div className="flex items-center gap-1">
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen)
          if (nextOpen) {
            setDraft(initialQuery)
            if (!initialQuery) setResults(null)
          }
        }}
      >
        <DialogTrigger
          render={
            <Button
              type="button"
              size="sm"
              variant={initialQuery ? "default" : "secondary"}
              aria-label={
                initialQuery
                  ? `Search active: ${initialQuery}. Tap to change.`
                  : "Search events and hosts"
              }
              className="max-w-[9.5rem] rounded-lg border border-border/70 font-heading font-medium shadow-xs sm:max-w-[13rem]"
            />
          }
        >
          <HugeiconsIcon
            icon={Search01Icon}
            data-icon="inline-start"
            aria-hidden="true"
          />
          {initialQuery ? (
            <span className="truncate">“{initialQuery}”</span>
          ) : (
            <span className="hidden sm:inline">Search</span>
          )}
        </DialogTrigger>

        <DialogContent
          showCloseButton={false}
          className="top-3 max-w-[calc(100%-1.5rem)] translate-y-0 gap-0 overflow-hidden rounded-2xl border border-border bg-popover/98 p-0 shadow-xl backdrop-blur-md sm:top-[10%] sm:max-w-lg"
        >
          <DialogTitle className="sr-only">Search events and hosts</DialogTitle>
          <DialogDescription className="sr-only">
            Real-time fuzzy search across Toronto events, venues, and hosts.
          </DialogDescription>

          <div className="flex items-center gap-2 border-b border-border/80 px-3 py-2.5">
            <HugeiconsIcon
              icon={Search01Icon}
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              ref={inputRef}
              type="search"
              autoFocus
              value={draft}
              aria-label="Search query"
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              className="h-9 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 sm:text-sm [&::-webkit-search-cancel-button]:hidden"
              onChange={(event) => {
                const next = event.target.value
                setDraft(next)
                if (!next.trim()) {
                  setResults(null)
                  setLoading(false)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  applyQueryToPage(draft)
                }
              }}
            />
            {draft && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Clear search text"
                onClick={() => {
                  setDraft("")
                  setResults(null)
                  setLoading(false)
                  inputRef.current?.focus()
                }}
              >
                <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0 font-heading text-muted-foreground"
              onClick={() => setOpen(false)}
            >
              Done
            </Button>
          </div>

          <div className="max-h-[min(48dvh,22rem)] overflow-y-auto p-2">
            {!trimmedDraft ? (
              <div className="flex flex-col gap-2.5 p-2">
                <p className="font-heading text-xs font-medium text-muted-foreground">
                  Quick ideas — typo-tolerant across titles, venues, and hosts
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTIONS.map((term) => (
                    <Button
                      key={term}
                      type="button"
                      size="xs"
                      variant="secondary"
                      className="rounded-full font-heading font-medium"
                      onClick={() => {
                        setDraft(term)
                        inputRef.current?.focus()
                      }}
                    >
                      {term}
                    </Button>
                  ))}
                </div>
              </div>
            ) : loading && !activeResults ? (
              <p
                role="status"
                className="px-3 py-6 text-center text-sm text-muted-foreground"
              >
                Searching…
              </p>
            ) : hasAnyHit && activeResults ? (
              <div className="flex flex-col gap-3">
                {activeResults.events.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between px-2 py-0.5">
                      <span className="font-heading text-xs font-semibold text-muted-foreground">
                        Events ({activeResults.totalEvents})
                      </span>
                      <div className="flex items-center gap-2">
                        {userCoords && (
                          <span className="inline-flex items-center gap-1 font-heading text-[11px] font-medium text-primary">
                            <HugeiconsIcon
                              icon={Gps01Icon}
                              className="size-3"
                              aria-hidden="true"
                            />
                            Distance from you
                          </span>
                        )}
                        {loading && (
                          <span className="text-[11px] text-muted-foreground">
                            Updating…
                          </span>
                        )}
                      </div>
                    </div>
                    {activeResults.events.map((event) => {
                      const distanceKm =
                        userCoords && event.lat !== null && event.lon !== null
                          ? haversineKm(userCoords, {
                              lat: event.lat,
                              lon: event.lon,
                            })
                          : null
                      const isNearby = distanceKm !== null && distanceKm < 2
                      const distanceLabel =
                        distanceKm !== null
                          ? formatDistanceKm(distanceKm)
                          : null

                      return (
                        <a
                          key={event.notionId}
                          href={withLumaSource(event.url)}
                          target="_blank"
                          rel="noopener"
                          className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none"
                        >
                          <HugeiconsIcon
                            icon={Calendar04Icon}
                            className="mt-0.5 size-4 shrink-0 text-primary"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-heading text-sm font-semibold text-popover-foreground">
                              <HighlightedText
                                text={event.name}
                                query={trimmedDraft}
                              />
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {event.relativeLabel ? (
                                <>
                                  <span className="font-medium text-primary">
                                    {event.relativeLabel}
                                  </span>
                                  {" · "}
                                </>
                              ) : null}
                              {event.dateLabel}
                              {event.venueName ? (
                                <>
                                  {" · "}
                                  <HighlightedText
                                    text={event.venueName}
                                    query={trimmedDraft}
                                  />
                                </>
                              ) : null}
                            </p>
                            {(event.hostNames.length > 0 || distanceLabel) && (
                              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground/85">
                                {distanceLabel && (
                                  <span
                                    className={
                                      isNearby
                                        ? "inline-flex items-center gap-0.5 font-heading font-semibold text-primary"
                                        : "inline-flex items-center gap-0.5 font-heading font-medium text-muted-foreground"
                                    }
                                  >
                                    <HugeiconsIcon
                                      icon={Gps01Icon}
                                      className="size-3"
                                      aria-hidden="true"
                                    />
                                    {isNearby
                                      ? `Nearby · ${distanceLabel.replace(" away", "")}`
                                      : distanceLabel}
                                  </span>
                                )}
                                {event.hostNames.length > 0 && (
                                  <span className="truncate">
                                    Hosted by{" "}
                                    <HighlightedText
                                      text={event.hostNames.join(", ")}
                                      query={trimmedDraft}
                                    />
                                  </span>
                                )}
                              </p>
                            )}
                          </div>
                          {event.isFree && (
                            <Badge className="shrink-0 bg-secondary font-heading text-[11px] font-medium text-secondary-foreground">
                              Free
                            </Badge>
                          )}
                        </a>
                      )
                    })}
                  </div>
                )}

                {activeResults.hosts.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="px-2 py-0.5 font-heading text-xs font-semibold text-muted-foreground">
                      Hosts ({activeResults.totalHosts})
                    </span>
                    {activeResults.hosts.map((host) => (
                      <Link
                        key={host.notionId}
                        href={`/hosts/${host.notionId}`}
                        onClick={() => setOpen(false)}
                        className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors hover:bg-accent/70 focus-visible:bg-accent/70 focus-visible:outline-none"
                      >
                        <HugeiconsIcon
                          icon={UsersRoundIcon}
                          className="mt-0.5 size-4 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-heading text-sm font-semibold text-popover-foreground">
                            <HighlightedText
                              text={host.name}
                              query={trimmedDraft}
                            />
                          </p>
                          {host.description && (
                            <p className="line-clamp-1 text-xs text-muted-foreground">
                              <HighlightedText
                                text={host.description}
                                query={trimmedDraft}
                              />
                            </p>
                          )}
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="px-3 py-6 text-center">
                <p className="font-heading text-sm font-medium text-popover-foreground">
                  No matches for “{trimmedDraft}”
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Try another keyword, neighbourhood, or host name.
                </p>
              </div>
            )}
          </div>

          {trimmedDraft && hasAnyHit && activeResults && (
            <div className="border-t border-border/80 bg-popover/95 p-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full justify-between rounded-xl font-heading font-medium"
                onClick={() => applyQueryToPage(trimmedDraft)}
              >
                <span>
                  Filter {basePath === "/hosts" ? "hosts" : "page"} by “
                  {trimmedDraft}” (
                  {basePath === "/hosts"
                    ? `${activeResults.totalHosts} ${activeResults.totalHosts === 1 ? "host" : "hosts"}`
                    : `${activeResults.totalEvents} ${activeResults.totalEvents === 1 ? "event" : "events"}`}
                  )
                </span>
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  data-icon="inline-end"
                  aria-hidden="true"
                />
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {initialQuery && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear active search"
          className="rounded-lg bg-card/80 text-muted-foreground hover:text-foreground"
          onClick={() => applyQueryToPage("")}
        >
          <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
