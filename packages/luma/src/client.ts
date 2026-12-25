import assert from "node:assert/strict"
import {
  array,
  boolean,
  nullable,
  number,
  optional,
  string,
  type,
  unknown,
  type Infer,
  type Struct,
} from "superstruct"

/** The public calendar at https://luma.com/lesslonelyto. */
export const LESSLONELY_CALENDAR_ID = "cal-Y1B5HvgaFol9ytX"

// These are the endpoints Luma's own public pages load. They need no account,
// but they are undocumented, so every field we rely on is validated here and a
// change in shape stops the run instead of producing wrong events.
const LUMA_API = "https://api.lu.ma"

const maybe = <Value>(struct: Struct<Value, unknown>) =>
  optional(nullable(struct as Struct<Value>))

const coordinate = type({ latitude: number(), longitude: number() })
const host = type({
  api_id: string(),
  name: maybe(string()),
  bio_short: maybe(string()),
  avatar_url: maybe(string()),
  instagram_handle: maybe(string()),
  website: maybe(string()),
})
const event = type({
  name: string(),
  url: string(),
  start_at: string(),
  end_at: maybe(string()),
  duration_interval: maybe(string()),
  cover_url: maybe(string()),
  location_type: maybe(string()),
  visibility: maybe(string()),
  geo_address_visibility: maybe(string()),
  geo_address_info: maybe(
    type({
      mode: maybe(string()),
      address: maybe(string()),
      full_address: maybe(string()),
      sublocality: maybe(string()),
      city: maybe(string()),
    })
  ),
  coordinate: maybe(coordinate),
  host: maybe(string()),
})
const entry = type({
  api_id: string(),
  platform: string(),
  event,
  hosts: maybe(array(host)),
  tags: maybe(array(type({ name: string() }))),
})
const calendarPage = type({
  entries: array(entry),
  has_more: boolean(),
  next_cursor: maybe(string()),
})
const details = type({
  event,
  hosts: array(host),
  sold_out: maybe(boolean()),
  ticket_types: array(
    type({
      type: string(),
      cents: maybe(number()),
      currency: maybe(string()),
      is_flexible: maybe(boolean()),
      is_hidden: maybe(boolean()),
      is_disabled: maybe(boolean()),
    })
  ),
  description_mirror: maybe(unknown()),
})

export type LumaEntry = Infer<typeof entry>
export type LumaEventDetails = Infer<typeof details>

/** Everything one run reads from Luma, saved so a plan can be replayed offline. */
export type LumaPull = {
  fetchedAt: string
  entries: LumaEntry[]
  /** Keyed by event slug. Null means the page no longer exists. */
  details: Record<string, LumaEventDetails | null>
}

export class LumaRateLimitError extends Error {
  constructor(path: string) {
    super(`Luma rate limit reached at ${path.split("?")[0]}. Try again later.`)
    this.name = "LumaRateLimitError"
  }
}

type Options = { fetchImpl?: typeof fetch; retryDelayMs?: number }

async function getJson(
  path: string,
  { fetchImpl = globalThis.fetch, retryDelayMs = 2000 }: Options,
  retries = 2
): Promise<unknown> {
  const response = await fetchImpl(`${LUMA_API}${path}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  })
  if (response.status === 404) return null
  // Luma sends no Retry-After, so a rate limit ends the run. The next scheduled
  // run tries again; retrying at once only extends the limit.
  if (response.status === 429) throw new LumaRateLimitError(path)
  if (response.status >= 500 && retries > 0) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    return getJson(path, { fetchImpl, retryDelayMs }, retries - 1)
  }
  assert(response.ok, `Luma ${path} returned HTTP ${response.status}.`)
  return response.json()
}

function read<Value>(
  value: unknown,
  struct: Struct<Value, unknown>,
  context: string
): Value {
  const [error, parsed] = (struct as Struct<Value>).validate(value)
  assert(
    !error,
    `Unexpected Luma ${context} at ${error?.path.join(".")}: expected ${error?.type}.`
  )
  return parsed as Value
}

/** Upcoming entries only: usually a single request. */
export async function fetchCalendarEntries(
  calendarId: string,
  options: Options = {}
): Promise<LumaEntry[]> {
  const entries: LumaEntry[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const query = new URLSearchParams({
      calendar_api_id: calendarId,
      period: "future",
      pagination_limit: "50",
      ...(cursor ? { pagination_cursor: cursor } : {}),
    })
    const page = read(
      await getJson(`/calendar/get-items?${query}`, options),
      calendarPage,
      "calendar page"
    )
    entries.push(...page.entries)
    cursor = undefined
    if (page.has_more) {
      assert(
        page.next_cursor && !seen.has(page.next_cursor),
        "Luma returned a missing or repeated calendar cursor."
      )
      cursor = page.next_cursor
      seen.add(cursor)
    }
  } while (cursor)
  return entries
}

/** Returns null when the event page no longer exists. */
export async function fetchEventDetails(
  slug: string,
  options: Options = {}
): Promise<LumaEventDetails | null> {
  const response = await getJson(
    `/url?${new URLSearchParams({ url: slug })}`,
    options
  )
  if (response === null) return null
  const { data } = read(
    response,
    type({ data: unknown() }),
    `event response for ${slug}`
  )
  return read(data, details, `event ${slug}`)
}

/** One request at a time, with a pause between event pages. */
export async function pullLuma(options: {
  calendarId: string
  /** Events we list that may have left the calendar. */
  extraSlugs?: string[]
  pauseMs?: number
  fetchImpl?: typeof fetch
}): Promise<LumaPull> {
  const { calendarId, extraSlugs = [], pauseMs = 1000, fetchImpl } = options
  const entries = await fetchCalendarEntries(calendarId, { fetchImpl })
  const slugs = new Set([
    ...entries
      .filter((item) => item.platform === "luma")
      .map((item) => item.event.url),
    ...extraSlugs,
  ])
  const pulled: LumaPull["details"] = {}
  for (const slug of slugs) {
    await new Promise((resolve) => setTimeout(resolve, pauseMs))
    pulled[slug] = await fetchEventDetails(slug, { fetchImpl })
  }
  return { fetchedAt: new Date().toISOString(), entries, details: pulled }
}
