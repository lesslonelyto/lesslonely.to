import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import test from "node:test"
import {
  directionsUrl,
  formatDistanceKm,
  formatVenueAddress,
  groupEventsByVenue,
  haversineKm,
  isFreeEvent,
  parseEventPlace,
  parseHomepageFilters,
  type MapEvent,
} from "./event-map.ts"

test("parseHomepageFilters validates view, category, when, and price params", () => {
  assert.deepEqual(parseHomepageFilters({}), {
    view: "list",
    categoryId: null,
    when: "all",
    price: "all",
  })

  assert.deepEqual(
    parseHomepageFilters({
      view: "map",
      category: "cat-123",
      when: "week",
      price: "free",
    }),
    {
      view: "map",
      categoryId: "cat-123",
      when: "week",
      price: "free",
    }
  )

  assert.deepEqual(
    parseHomepageFilters({
      view: "unknown",
      category: "bad\0id",
      when: "month",
      price: "paid",
    }),
    {
      view: "list",
      categoryId: null,
      when: "all",
      price: "all",
    }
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
})

test("directionsUrl and distance formatting handle Toronto venues cleanly", () => {
  const url = directionsUrl({
    lat: 43.667092,
    lon: -79.400478,
    name: "Alternity",
    address: "333 Bloor St W, Toronto",
  })
  assert.match(url, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/)
  assert.match(url, /333%20Bloor%20St%20W/)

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
