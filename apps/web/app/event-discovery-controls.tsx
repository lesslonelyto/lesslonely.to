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
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react"
import { FollowCalendarMenu } from "./calendar-menu"
import { SearchDialog } from "./search-dialog"

type MoneyParticle = {
  id: number
  x: number
  y: number
  tx: number
  ty: number
  rot: number
  glyph: string
}

type TorontoToast = {
  id: number
  x: number
  y: number
  text: string
}

const TORONTO_GLYPHS = ["✨", "🎷", "$0", "💖", "🦝", "🚋", "🔥"]
const TORONTO_QUIPS = [
  "Bigger. Brighter. Sexier. Still $0 ✨",
  "Smooth jazz plays softly in the PATH 🎷",
  "We could do MORE… (still literally $0)",
  "Bloor & Bathurst energy: DON'T FAINT AT $0!",
  "No $19 cocktails. Just free vibes & smooth sax 🎷",
  "Even the Trinity Bellwoods white squirrel blushed ✨",
]

function playSmoothJazzSax(activatingFree: boolean) {
  if (typeof window === "undefined") return
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime

    if (!activatingFree) {
      // Iconic 3-note TTC Line 1 chime when turning off the glam
      const ttc: Array<[number, number]> = [
        [783.99, 0],
        [659.25, 0.15],
        [523.25, 0.3],
      ]
      for (const [freq, offset] of ttc) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = "triangle"
        osc.frequency.setValueAtTime(freq, now + offset)
        gain.gain.setValueAtTime(0.0001, now + offset)
        gain.gain.linearRampToValueAtTime(0.14, now + offset + 0.01)
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.35)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(now + offset)
        osc.stop(now + offset + 0.38)
      }
      return
    }

    // Warm velvety Rhodes jazz chord pad (Dm9)
    const padFreqs = [293.66, 349.23, 440.0, 523.25, 659.25]
    for (const freq of padFreqs) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "sine"
      osc.frequency.setValueAtTime(freq, now)
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.linearRampToValueAtTime(0.032, now + 0.14)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.0)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now)
      osc.stop(now + 2.05)
    }

    // Sultry 80s saxophone riff (filtered sawtooth + expressive vibrato)
    const saxNotes: Array<[number, number, number]> = [
      [659.25, 0.02, 0.32], // E5
      [587.33, 0.34, 0.24], // D5
      [493.88, 0.58, 0.32], // B4
      [392.0, 0.9, 0.42], // G4
      [659.25, 1.32, 0.65], // E5 hold with vibrato
    ]
    for (const [freq, offset, dur] of saxNotes) {
      const start = now + offset
      const osc = ctx.createOscillator()
      const filter = ctx.createBiquadFilter()
      const gain = ctx.createGain()
      const lfo = ctx.createOscillator()
      const lfoGain = ctx.createGain()

      osc.type = "sawtooth"
      osc.frequency.setValueAtTime(freq * 0.985, start)
      osc.frequency.exponentialRampToValueAtTime(freq, start + 0.06)

      lfo.type = "sine"
      lfo.frequency.setValueAtTime(5.4, start)
      lfoGain.gain.setValueAtTime(freq * 0.012, start)
      lfo.connect(lfoGain)
      lfoGain.connect(osc.frequency)

      filter.type = "lowpass"
      filter.frequency.setValueAtTime(1150, start)
      filter.Q.setValueAtTime(2.2, start)

      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.linearRampToValueAtTime(0.11, start + 0.05)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur)

      osc.connect(filter)
      filter.connect(gain)
      gain.connect(ctx.destination)

      lfo.start(start)
      osc.start(start)
      lfo.stop(start + dur + 0.05)
      osc.stop(start + dur + 0.05)
    }
  } catch {
    // Ignore audio errors if blocked by browser policy.
  }
}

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
  const particleSeedRef = useRef(1)
  const quipIndexRef = useRef(0)
  const [jiggling, setJiggling] = useState(false)
  const [particles, setParticles] = useState<MoneyParticle[]>([])
  const [toast, setToast] = useState<TorontoToast | null>(null)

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

  function handleFreeClick(event: MouseEvent<HTMLButtonElement>) {
    const activatingFree = price !== "free"
    const rect = event.currentTarget.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2

    setJiggling(false)
    requestAnimationFrame(() => setJiggling(true))
    window.setTimeout(() => setJiggling(false), 540)

    const burst: MoneyParticle[] = Array.from({ length: 11 }, (_, idx) => {
      const angle =
        -Math.PI * 0.9 +
        (idx / 10) * (Math.PI * 0.8) +
        (Math.random() - 0.5) * 0.25
      const distance = 65 + Math.random() * 75
      return {
        id: particleSeedRef.current++,
        x: cx,
        y: cy,
        tx: Math.round(Math.cos(angle) * distance),
        ty: Math.round(Math.sin(angle) * distance - 20),
        rot: Math.round((Math.random() - 0.5) * 70),
        glyph: TORONTO_GLYPHS[idx % TORONTO_GLYPHS.length],
      }
    })
    setParticles((prev) => [...prev, ...burst])
    window.setTimeout(() => {
      const ids = new Set(burst.map((p) => p.id))
      setParticles((prev) => prev.filter((p) => !ids.has(p.id)))
    }, 980)

    if (activatingFree) {
      const nextToast: TorontoToast = {
        id: particleSeedRef.current++,
        x: Math.min(Math.max(cx, 175), window.innerWidth - 175),
        y: Math.max(16, rect.top - 44),
        text: TORONTO_QUIPS[quipIndexRef.current % TORONTO_QUIPS.length],
      }
      quipIndexRef.current += 1
      setToast(nextToast)
      window.setTimeout(() => {
        setToast((curr) => (curr?.id === nextToast.id ? null : curr))
      }, 2850)
    }

    playSmoothJazzSax(activatingFree)
    updateParams({ price: activatingFree ? "free" : null })
  }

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
              <span className="text-xs opacity-80 max-[380px]:hidden">
                ({mappedCount})
              </span>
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

          <FollowCalendarMenu
            compact
            follow={{ path: "/calendar.ics", title: "Follow all events" }}
            className="shrink-0 rounded-lg border border-border/70 shadow-xs"
          />

          <Button
            type="button"
            size="sm"
            variant={price === "free" ? "default" : "secondary"}
            aria-pressed={price === "free"}
            className={`shrink-0 rounded-lg border border-border/70 font-heading font-semibold shadow-xs transition-all ${
              price === "free" ? "ll-free-glam px-2.5 sm:px-3.5" : ""
            } ${jiggling ? "ll-free-jiggle" : ""}`}
            onClick={handleFreeClick}
          >
            <HugeiconsIcon
              icon={Ticket01Icon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            {price === "free" ? "Free ✨" : "Free"}
          </Button>
          {toast && (
            <div
              key={toast.id}
              aria-hidden="true"
              className="ll-toronto-toast rounded-full border border-border bg-card/95 px-3 py-1 font-heading text-xs font-semibold text-card-foreground shadow-md backdrop-blur-sm"
              style={{ left: `${toast.x}px`, top: `${toast.y}px` }}
            >
              {toast.text}
            </div>
          )}
          {particles.map((particle) => (
            <span
              key={particle.id}
              aria-hidden="true"
              className="ll-money-particle text-primary"
              style={
                {
                  left: `${particle.x}px`,
                  top: `${particle.y}px`,
                  "--tx": `${particle.tx}px`,
                  "--ty": `${particle.ty}px`,
                  "--rot": `${particle.rot}deg`,
                } as CSSProperties
              }
            >
              {particle.glyph}
            </span>
          ))}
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
