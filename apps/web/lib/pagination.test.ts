import assert from "node:assert/strict"
import test from "node:test"
import {
  buildPageNumbers,
  buildPaginatedHref,
  paginateByDay,
  paginateItems,
  parsePageParam,
} from "./pagination.ts"

test("parsePageParam parses positive integers and defaults invalid values to 1", () => {
  assert.equal(parsePageParam(undefined), 1)
  assert.equal(parsePageParam(""), 1)
  assert.equal(parsePageParam("0"), 1)
  assert.equal(parsePageParam("-3"), 1)
  assert.equal(parsePageParam("abc"), 1)
  assert.equal(parsePageParam("2"), 2)
  assert.equal(parsePageParam("14"), 14)
})

test("buildPageNumbers produces compact ellipsis sequences", () => {
  assert.deepEqual(buildPageNumbers(1, 3), [1, 2, 3])
  assert.deepEqual(buildPageNumbers(1, 8), [1, 2, "ellipsis", 8])
  assert.deepEqual(buildPageNumbers(5, 10), [
    1,
    "ellipsis",
    4,
    5,
    6,
    "ellipsis",
    10,
  ])
  assert.deepEqual(buildPageNumbers(10, 10), [1, "ellipsis", 9, 10])
})

test("paginateByDay never splits a single day across pages and clamps out-of-range pages", () => {
  const groups = [
    { key: "day-1", items: ["a1", "a2", "a3"] },
    { key: "day-2", items: ["b1", "b2", "b3", "b4"] },
    { key: "day-3", items: ["c1", "c2", "c3", "c4", "c5"] },
    { key: "day-4", items: ["d1", "d2"] },
  ]

  // Target size 6:
  // Page 1: day-1 (3) — adding day-2 (4) would be 7 > 6, so day-2 starts Page 2!
  // Page 2: day-2 (4) — adding day-3 (5) would be 9 > 6, so day-3 starts Page 3!
  // Page 3: day-3 (5) — adding day-4 (2) would be 7 > 6, so day-4 starts Page 4!
  const p1 = paginateByDay(groups, 1, 6)
  assert.equal(p1.page, 1)
  assert.equal(p1.totalPages, 4)
  assert.equal(p1.totalItems, 14)
  assert.equal(p1.startItem, 1)
  assert.equal(p1.endItem, 3)
  assert.deepEqual(
    p1.groups.map((g) => g.key),
    ["day-1"]
  )

  // Oversized single day stays intact on its own page
  const bigDay = [
    { key: "huge", items: Array.from({ length: 15 }, (_, i) => i) },
  ]
  const hugePage = paginateByDay(bigDay, 1, 12)
  assert.equal(hugePage.totalPages, 1)
  assert.equal(hugePage.groups[0].items.length, 15)

  // Out-of-range page clamps cleanly to last page
  const clamped = paginateByDay(groups, 99, 6)
  assert.equal(clamped.page, 4)
  assert.equal(clamped.startItem, 13)
  assert.equal(clamped.endItem, 14)
})

test("paginateItems and buildPaginatedHref slice flat lists and preserve query params", () => {
  const hosts = Array.from({ length: 40 }, (_, i) => `Host ${i + 1}`)
  const p2 = paginateItems(hosts, 2, 18)
  assert.equal(p2.page, 2)
  assert.equal(p2.totalPages, 3)
  assert.equal(p2.startItem, 19)
  assert.equal(p2.endItem, 36)
  assert.equal(p2.items.length, 18)

  assert.equal(
    buildPaginatedHref("/", { q: "coffee", price: "free" }, 1),
    "/?q=coffee&price=free"
  )
  assert.equal(
    buildPaginatedHref("/", { q: "coffee", price: "free" }, 2),
    "/?q=coffee&price=free&page=2"
  )
  assert.equal(buildPaginatedHref("/hosts", { q: null }, 1), "/hosts")
  assert.equal(
    buildPaginatedHref("/hosts", { q: "quiet" }, 2),
    "/hosts?q=quiet&page=2"
  )
})
