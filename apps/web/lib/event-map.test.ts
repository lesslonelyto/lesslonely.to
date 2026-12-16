import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import test from "node:test"
import {
  appleMapsDirectionsUrl,
  buildDateRibbonSummary,
  detectDirectionsPlatform,
  directionsUrl,
  formatDistanceKm,
  formatVenueAddress,
  formatVenueDateSpan,
  googleMapsDirectionsUrl,
  groupEventsByVenue,
  groupVenueEventsBySeries,
  haversineKm,
  isFreeEvent,
  matchesDateFilter,
  parseEventPlace,
  parseHomepageFilters,
  type MapEvent,
} from "./event-map.ts"

test("parseHomepageFilters validates view, category, when, day, price, q, and page params", () => {
  assert.deepEqual(parseHomepageFilters({}), {
    view: "list",
    categoryId: null,
    when: "all",
    day: null,
    price: "all",
    q: "",
    page: 1,
  })

  assert.deepEqual(
    parseHomepageFilters({
      view: "map",
      category: "cat-123",
      when: "next-week",
      price: "free",
      q: "  reading   night ",
      page: "2",
    }),
    {
      view: "map",
      categoryId: "cat-123",
      when: "next-week",
      day: null,
      price: "free",
      q: "reading night",
      page: 2,
    }
  )

  assert.deepEqual(
    parseHomepageFilters({
      view: "map",
      when: "week",
      day: "2026-12-19",
    }),
    {
      view: "map",
      categoryId: null,
      when: "all",
      day: "2026-12-19",
      price: "all",
      q: "",
      page: 1,
    }
  )

  assert.deepEqual(
    parseHomepageFilters({
      view: "unknown",
      category: "bad\0id",
      when: "month",
      day: "invalid-day",
      price: "paid",
      q: "hello\0world",
      page: "-5",
    }),
    {
      view: "list",
      categoryId: null,
      when: "all",
      day: null,
      price: "all",
      q: "helloworld",
      page: 1,
    }
  )
})

test("buildDateRibbonSummary and matchesDateFilter bucket Toronto days, next week, and later", () => {
  const now = new Date("2026-12-15T22:00:00.000Z") // Tue Dec 15 5:00 PM Toronto
  const dates = [
    new Date("2026-12-15T23:00:00.000Z"), // Tue Dec 15 (today)
    new Date("2026-12-19T17:00:00.000Z"), // Sat Dec 19
    new Date("2026-12-19T23:00:00.000Z"), // Sat Dec 19
    new Date("2026-12-23T20:00:00.000Z"), // Wed Dec 23 (next week)
    new Date("2027-01-07T23:00:00.000Z"), // Jan 7 (later)
    new Date("2027-03-07T23:00:00.000Z"), // Mar 7 (later)
  ]

  const summary = buildDateRibbonSummary(dates, now)
  assert.equal(summary.allCount, 6)
  assert.deepEqual(
    summary.days.map((d) => ({
      key: d.key,
      isToday: d.isToday,
      count: d.count,
    })),
    [
      { key: "2026-12-15", isToday: true, count: 1 },
      { key: "2026-12-19", isToday: false, count: 2 },
    ]
  )
  assert.equal(summary.nextWeek.count, 1)
  assert.equal(summary.nextWeek.rangeLabel, "Dec 22–28")
  assert.equal(summary.later.count, 2)
  assert.equal(summary.later.rangeLabel, "Jan–Mar")

  assert.equal(
    matchesDateFilter(dates[1], { when: "all", day: "2026-12-19" }, now),
    true
  )
  assert.equal(
    matchesDateFilter(dates[0], { when: "all", day: "2026-12-19" }, now),
    false
  )
  assert.equal(
    matchesDateFilter(dates[3], { when: "next-week", day: null }, now),
    true
  )
  assert.equal(
    matchesDateFilter(dates[4], { when: "later", day: null }, now),
    true
  )
})

test("parseEventPlace validates coordinates and trims venue text", () => {
  assert.deepEqual(
    parseEventPlace({
      lat: 43.667092,
      lon: -79.400478,
      name: "  Alternity  ",
      address: " 333 Bloor St W, Toronto ",
    }),
    {
      lat: 43.667092,
      lon: -79.400478,
      name: "Alternity",
      address: "333 Bloor St W, Toronto",
    }
  )

  assert.equal(parseEventPlace(null), null)
  assert.equal(parseEventPlace({ lat: "43.6", lon: -79.4 }), null)
  assert.equal(parseEventPlace({ lat: 95, lon: -79.4 }), null)
  assert.equal(parseEventPlace({ lat: 43.6, lon: Number.NaN }), null)
})

test("groupEventsByVenue merges co-located events and sorts chronologically", () => {
  const makeEvent = (overrides: Partial<MapEvent>): MapEvent => ({
    notionId: "00000000-0000-4000-8000-000000000001",
    name: "Event",
    description: "",
    url: "https://lu.ma/example",
    startsAtIso: "2027-01-20T23:00:00.000Z",
    coverImageUrls: [],
    priceMin: null,
    priceMax: null,
    place: {
      lat: 43.667092,
      lon: -79.400478,
      name: "Alternity",
      address: "Alternity, 333 Bloor St W, Toronto",
    },
    hosts: [],
    categories: [{ notionId: "c1", name: "Social", color: "blue" }],
    ...overrides,
  })

  const clusters = groupEventsByVenue([
    makeEvent({
      notionId: "00000000-0000-4000-8000-000000000002",
      name: "Later Event",
      startsAtIso: "2027-02-07T23:00:00.000Z",
      priceMin: 10,
      priceMax: 10,
    }),
    makeEvent({
      notionId: "00000000-0000-4000-8000-000000000001",
      name: "Earlier Event",
      startsAtIso: "2027-01-10T23:00:00.000Z",
    }),
    makeEvent({
      notionId: "00000000-0000-4000-8000-000000000003",
      name: "Different Venue",
      place: {
        lat: 43.647175,
        lon: -79.399412,
        name: "Waterworks Food Hall",
        address: "50 Brant St, Toronto",
      },
    }),
  ])

  assert.equal(clusters.length, 2)
  const alternity = clusters.find((c) => c.venueName === "Alternity")
  assert(alternity)
  assert.equal(alternity.events.length, 2)
  assert.equal(alternity.events[0].name, "Earlier Event")
  assert.equal(alternity.events[1].name, "Later Event")
  assert.equal(alternity.hasFreeEvent, true)
  assert.equal(isFreeEvent(null, null), true)
  assert.equal(isFreeEvent(0, 0), true)
  assert.equal(isFreeEvent(10, 15), false)
  assert.equal(alternity.isRecurringSeriesOnly, false)

  const recurringClusters = groupEventsByVenue([
    makeEvent({
      notionId: "00000000-0000-4000-8000-000000000010",
      name: "Social Reading Night #39",
      startsAtIso: "2026-12-15T23:00:00.000Z",
      seriesId: "series-reading",
      seriesName: "Social Reading Night",
    }),
    makeEvent({
      notionId: "00000000-0000-4000-8000-000000000011",
      name: "Social Reading Night #40",
      startsAtIso: "2027-01-19T23:00:00.000Z",
      seriesId: "series-reading",
      seriesName: "Social Reading Night",
    }),
  ])
  assert.equal(recurringClusters.length, 1)
  assert.equal(recurringClusters[0].isRecurringSeriesOnly, true)
  assert.equal(
    formatVenueDateSpan(recurringClusters[0].events),
    "Dec 15 – Jan 19"
  )
  const seriesGroups = groupVenueEventsBySeries(recurringClusters[0].events)
  assert.equal(seriesGroups.length, 1)
  assert.equal(seriesGroups[0].isRecurring, true)
  assert.equal(seriesGroups[0].events.length, 2)
})

test("directionsUrl builds native Apple Maps (iOS) and Google Maps (Android/desktop) links", () => {
  const place = {
    lat: 43.667092,
    lon: -79.400478,
    name: "Alternity",
    address: "333 Bloor St W, Toronto",
  }
  const googleUrl = googleMapsDirectionsUrl(place)
  assert.match(
    googleUrl,
    /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/
  )
  assert.match(googleUrl, /333%20Bloor%20St%20W/)

  const appleUrl = appleMapsDirectionsUrl(place)
  assert.match(appleUrl, /^https:\/\/maps\.apple\.com\/\?/)
  assert.match(appleUrl, /daddr=333\+Bloor\+St\+W/)
  assert.match(appleUrl, /ll=43\.667092%2C-79\.400478/)

  assert.equal(directionsUrl(place, "ios"), appleUrl)
  assert.equal(directionsUrl(place, "android"), googleUrl)
  assert.equal(directionsUrl(place, "desktop"), googleUrl)

  assert.equal(
    detectDirectionsPlatform(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"
    ),
    "ios"
  )
  assert.equal(
    detectDirectionsPlatform(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      5
    ),
    "ios"
  )
  assert.equal(
    detectDirectionsPlatform("Mozilla/5.0 (Linux; Android 15; Pixel 9)"),
    "android"
  )
  assert.equal(
    detectDirectionsPlatform(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      0
    ),
    "desktop"
  )

  // CN Tower to Bloor-Yonge is ~2.8 km
  const km = haversineKm(
    { lat: 43.6426, lon: -79.3871 },
    { lat: 43.6709, lon: -79.3857 }
  )
  assert.ok(km > 2.5 && km < 3.5, `Expected ~3.1 km, got ${km}`)
  assert.equal(formatDistanceKm(0.42), "400 m away")
  assert.equal(formatDistanceKm(2.84), "2.8 km away")
  assert.equal(
    formatVenueAddress(
      "Creeds Coffee Bar",
      "Creeds Coffee Bar, 450 Dupont St, Toronto, ON M5R 3P3, Canada"
    ),
    "450 Dupont St, Toronto, ON M5R 3P3, Canada"
  )
  assert.equal(
    formatVenueAddress("Alternity", "333 Bloor St W, Toronto"),
    "333 Bloor St W, Toronto"
  )
})

test("maplibre-gl stays pinned to 5.x for Next.js 16 Turbopack inline worker compatibility", () => {
  const webPkgPath = resolve(import.meta.dirname, "../package.json")
  const webPkg = JSON.parse(readFileSync(webPkgPath, "utf8")) as {
    dependencies?: Record<string, string>
  }
  const version = webPkg.dependencies?.["maplibre-gl"] ?? ""
  assert.match(
    version,
    /^\^?5\./,
    `maplibre-gl must remain on 5.x (found "${version}"); 6.x breaks Next.js 16 Turbopack worker bundling ("Worker failed to load").`
  )
})

test("ThemeProvider keeps a project-scoped storageKey to prevent localhost dark-mode bleed", () => {
  const layoutPath = resolve(import.meta.dirname, "../app/layout.tsx")
  const layoutSource = readFileSync(layoutPath, "utf8")
  assert.match(
    layoutSource,
    /storageKey=["']lesslonely-theme["']/,
    'apps/web/app/layout.tsx must set storageKey="lesslonely-theme" on ThemeProvider.'
  )
})
