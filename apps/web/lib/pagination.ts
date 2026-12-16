export type PageToken = number | "ellipsis"

export type DayGroup<T> = {
  key: string
  items: T[]
}

export type DayPaginationResult<T> = {
  page: number
  totalPages: number
  totalItems: number
  startItem: number
  endItem: number
  groups: DayGroup<T>[]
  pageNumbers: PageToken[]
}

export type ListPaginationResult<T> = {
  page: number
  totalPages: number
  totalItems: number
  startItem: number
  endItem: number
  items: T[]
  pageNumbers: PageToken[]
}

export function parsePageParam(raw: string | string[] | undefined): number {
  const value = typeof raw === "string" ? raw.trim() : ""
  if (!/^\d+$/.test(value)) return 1
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1
}

/**
 * Produces a compact, mobile-friendly page number sequence (at most 7 tokens)
 * with ellipsis gaps for large page counts.
 */
export function buildPageNumbers(
  currentPage: number,
  totalPages: number
): PageToken[] {
  if (totalPages <= 1) return [1]
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const tokens: PageToken[] = [1]
  const start = Math.max(2, currentPage - 1)
  const end = Math.min(totalPages - 1, currentPage + 1)

  if (start > 2) tokens.push("ellipsis")
  for (let p = start; p <= end; p += 1) {
    tokens.push(p)
  }
  if (end < totalPages - 1) tokens.push("ellipsis")
  tokens.push(totalPages)

  return tokens
}

/**
 * Smart day-aware pagination: packs chronological day groups into pages around
 * `targetPageSize` events without ever splitting a single day across two pages.
 */
export function paginateByDay<T>(
  dayGroups: DayGroup<T>[],
  requestedPage: number,
  targetPageSize = 12
): DayPaginationResult<T> {
  const nonEmptyGroups = dayGroups.filter((group) => group.items.length > 0)
  const totalItems = nonEmptyGroups.reduce(
    (sum, group) => sum + group.items.length,
    0
  )

  if (totalItems === 0) {
    return {
      page: 1,
      totalPages: 1,
      totalItems: 0,
      startItem: 0,
      endItem: 0,
      groups: [],
      pageNumbers: [1],
    }
  }

  const pages: Array<{ groups: DayGroup<T>[]; count: number }> = []
  let currentGroups: DayGroup<T>[] = []
  let currentCount = 0

  for (const group of nonEmptyGroups) {
    const groupSize = group.items.length
    if (currentGroups.length > 0 && currentCount + groupSize > targetPageSize) {
      pages.push({ groups: currentGroups, count: currentCount })
      currentGroups = [group]
      currentCount = groupSize
    } else {
      currentGroups.push(group)
      currentCount += groupSize
    }
  }
  if (currentGroups.length > 0) {
    pages.push({ groups: currentGroups, count: currentCount })
  }

  const totalPages = pages.length
  const page = Math.min(Math.max(1, requestedPage), totalPages)
  const itemsBefore = pages
    .slice(0, page - 1)
    .reduce((sum, p) => sum + p.count, 0)
  const activePage = pages[page - 1]

  return {
    page,
    totalPages,
    totalItems,
    startItem: itemsBefore + 1,
    endItem: itemsBefore + activePage.count,
    groups: activePage.groups,
    pageNumbers: buildPageNumbers(page, totalPages),
  }
}

/** Fixed-size pagination for flat directories (such as `/hosts`). */
export function paginateItems<T>(
  items: T[],
  requestedPage: number,
  pageSize = 18
): ListPaginationResult<T> {
  const totalItems = items.length
  if (totalItems === 0) {
    return {
      page: 1,
      totalPages: 1,
      totalItems: 0,
      startItem: 0,
      endItem: 0,
      items: [],
      pageNumbers: [1],
    }
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  const page = Math.min(Math.max(1, requestedPage), totalPages)
  const startOffset = (page - 1) * pageSize
  const pageItems = items.slice(startOffset, startOffset + pageSize)

  return {
    page,
    totalPages,
    totalItems,
    startItem: startOffset + 1,
    endItem: startOffset + pageItems.length,
    items: pageItems,
    pageNumbers: buildPageNumbers(page, totalPages),
  }
}

/** Builds a clean paginated href while preserving active query parameters. */
export function buildPaginatedHref(
  basePath: string,
  params: Record<string, string | null | undefined>,
  nextPage: number
): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (key === "page") continue
    if (value) search.set(key, value)
  }
  if (nextPage > 1) {
    search.set("page", String(nextPage))
  }
  const query = search.toString()
  return query ? `${basePath}?${query}` : basePath
}
