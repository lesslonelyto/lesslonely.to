import assert from "node:assert/strict"
import {
  array,
  boolean,
  enums,
  intersection,
  literal,
  nullable,
  number,
  optional,
  pattern,
  record,
  refine,
  string,
  type,
  union,
  unknown,
  type Infer,
  type StructError,
} from "superstruct"
import { Prisma } from "../generated/prisma/client.ts"
import { database } from "./db.ts"
import { torontoTimezone } from "./toronto.ts"

const sources = {
  events: [
    "42bd87c5-7a36-8007-af63-000b33dc807c",
    {
      name: ["title", "title"],
      description: ["skill_description", "rich_text"],
      when: ["%3Cz%3BK", "date"],
      series: ["Fo%7C~", "relation"],
      hosts: ["LjUn", "relation"],
      categories: ["%5BtHE", "multi_select"],
      type: ["%5EKJh", "select"],
      coverImages: ["MxV%3B", "files"],
      url: ["bCkJ", "url"],
      place: ["fzXy", "place"],
      priceMax: ["kekP", "number"],
      priceMin: ["qOEM", "number"],
    },
  ],
  series: [
    "430d87c5-7a36-8061-bfcb-000b5c41aaa7",
    {
      name: ["title", "title"],
      hosts: ["le%3C%7B", "relation"],
    },
  ],
  hosts: [
    "430d87c5-7a36-80ff-a3f4-000bd71f4dd6",
    {
      name: ["title", "title"],
      type: ["dtLH", "select"],
      description: ["M%5Eyd", "rich_text"],
      instagramUrl: ["axg%3E", "url"],
      lumaCalendarUrl: ["%3D%3Bj%3F", "url"],
      websiteUrl: ["cRJ%40", "url"],
      displayPictures: ["skill_files", "files"],
    },
  ],
} as const

const notionId = pattern(
  string(),
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
)
const isoDate = refine(
  string(),
  "ISO date or timestamp",
  (value) =>
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
      value
    ) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) ===
      value.slice(0, 10)
)
const property = intersection([
  type({ id: string(), type: string() }),
  record(string(), unknown()),
])
const dataSource = type({
  object: literal("data_source"),
  properties: record(string(), property),
})
const page = type({
  object: literal("page"),
  id: notionId,
  is_archived: boolean(),
  in_trash: boolean(),
  last_edited_time: isoDate,
  properties: record(string(), property),
})
const queryResult = type({
  object: literal("list"),
  results: array(union([page, type({ object: literal("data_source") })])),
  has_more: boolean(),
  next_cursor: nullable(string()),
  request_status: optional(type({ type: enums(["complete", "incomplete"]) })),
})

const richText = array(type({ plain_text: string() }))
const option = type({ name: string() })
const categoryOption = type({ id: string(), name: string(), color: string() })
const categoryOptions = type({
  multi_select: type({ options: array(categoryOption) }),
})
const propertyValues = {
  title: richText,
  rich_text: richText,
  date: nullable(
    type({
      start: isoDate,
      end: nullable(isoDate),
      time_zone: nullable(string()),
    })
  ),
  relation: array(type({ id: notionId })),
  multi_select: array(type({ id: string() })),
  select: nullable(option),
  files: array(
    union([
      type({ type: literal("file") }),
      type({ type: literal("external"), external: type({ url: string() }) }),
    ])
  ),
  url: nullable(string()),
  place: nullable(record(string(), unknown())),
  number: nullable(refine(number(), "finite number", Number.isFinite)),
}

type Fields = Readonly<
  Record<string, readonly [string, keyof typeof propertyValues]>
>
type ParsedFields<Mapping extends Fields> = {
  [Key in keyof Mapping]: Infer<(typeof propertyValues)[Mapping[Key][1]]>
}

function readNotion<Value>(
  value: unknown,
  schema: {
    validate(value: unknown): [StructError, undefined] | [undefined, Value]
  },
  context: string
) {
  const [error, parsed] = schema.validate(value)
  if (error) {
    const path = error.path.length ? ` at ${error.path.join(".")}` : ""
    throw new Error(
      `Invalid Notion ${context}${path}: expected ${error.refinement ?? error.type}.`
    )
  }
  return parsed
}

function propertiesById(properties: Record<string, Infer<typeof property>>) {
  return new Map(
    Object.values(properties).map((property) => [property.id, property])
  )
}

async function notionRequest(
  path: string,
  body?: { page_size: number; archive_status: "active"; start_cursor?: string },
  retries = 2
): Promise<unknown> {
  const response = await fetch(`https://api.notion.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      "Notion-Version": "2026-12-01",
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  })
  if (response.status === 429 && retries > 0) {
    const wait = Number(response.headers.get("Retry-After")) || 1
    if (wait <= 5) {
      await new Promise((resolve) => setTimeout(resolve, wait * 1000))
      return notionRequest(path, body, retries - 1)
    }
  }
  assert(
    response.ok,
    `Notion ${path.split("?")[0]} returned HTTP ${response.status}.`
  )
  return response.json()
}

async function loadRows<Mapping extends Fields>([sourceId, fields]: readonly [
  string,
  Mapping,
]) {
  const path = `data_sources/${sourceId}`
  const source = readNotion(
    await notionRequest(path),
    dataSource,
    `data source ${sourceId}`
  )
  const properties = propertiesById(source.properties)
  const query = new URLSearchParams()
  for (const [id, type] of Object.values(fields)) {
    assert.equal(
      properties.get(id)?.type,
      type,
      `Notion property ${id} changed in ${sourceId}.`
    )
    query.append("filter_properties", decodeURIComponent(id))
  }

  const rows = []
  let cursor: string | undefined
  const seenCursors = new Set<string>()
  do {
    const context = `query for ${sourceId}`
    const page = readNotion(
      await notionRequest(`${path}/query?${query}`, {
        page_size: 100,
        archive_status: "active",
        start_cursor: cursor,
      }),
      queryResult,
      context
    )
    assert(
      page.request_status?.type !== "incomplete",
      `Notion ${context} is incomplete.`
    )
    if (page.has_more) {
      const nextCursor = page.next_cursor
      assert(
        nextCursor && !seenCursors.has(nextCursor),
        `Invalid or repeated cursor in Notion ${context}.`
      )
      seenCursors.add(nextCursor)
      cursor = nextCursor
    } else {
      assert.equal(
        page.next_cursor,
        null,
        `Invalid final cursor in Notion ${context}.`
      )
      cursor = undefined
    }

    for (const row of page.results) {
      if (row.object !== "page" || row.is_archived || row.in_trash) continue
      const pageContext = `page ${row.id} in ${sourceId}`
      const values = propertiesById(row.properties)
      const entries = Object.entries(fields).map(([key, [id, type]]) => {
        const field = `${key} on ${pageContext}`
        const property = values.get(id)
        assert(
          property && property.type === type,
          `Missing or invalid Notion ${field}.`
        )
        if (type === "relation") {
          assert.equal(
            property.has_more,
            false,
            `Notion relation ${field} is truncated or missing its completion flag.`
          )
        }
        return [
          key,
          readNotion<ParsedFields<Fields>[string]>(
            property[type],
            propertyValues[type],
            field
          ),
        ] as const
      })
      rows.push({
        notionId: row.id,
        editedAt: new Date(row.last_edited_time),
        hasNotionPage: true,
        ...(Object.fromEntries(entries) as ParsedFields<Mapping>),
      })
    }
  } while (cursor)
  return { rows, properties }
}

const plainText = (fragments: Infer<typeof richText>) =>
  fragments.map((fragment) => fragment.plain_text).join("")
const externalUrls = (files: Infer<typeof propertyValues.files>) =>
  files
    .filter((file) => file.type === "external")
    .map((file) => file.external.url)
const relationIds = (
  values: Infer<typeof propertyValues.relation>,
  activeIds: Set<string>
) =>
  values
    .filter(({ id }) => activeIds.has(id))
    .map(({ id }) => ({ notionId: id }))

const torontoOffset = new Intl.DateTimeFormat("en-CA", {
  timeZone: torontoTimezone,
  timeZoneName: "longOffset",
})

function eventBound(value: string | null | undefined, fallbackTime: string) {
  if (!value) return null
  if (value.length !== 10) return new Date(value)

  const wallTime = Date.parse(`${value}T${fallbackTime}:00Z`)
  const offsetAt = (instant: number) => {
    const zone = torontoOffset
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")
    assert(zone)
    const [hours = 0, minutes = 0, seconds = 0] = zone.value
      .slice(4)
      .split(":")
      .map(Number)
    const sign = zone.value.startsWith("GMT-") ? -1 : 1
    return sign * (hours * 3600 + minutes * 60 + seconds) * 1000
  }
  // The UTC estimate can fall on the opposite side of a clock change.
  return new Date(wallTime - offsetAt(wallTime - offsetAt(wallTime)))
}

export function dateColumns(value: Infer<typeof propertyValues.date>) {
  const { start, end, time_zone: timeZone } = value ?? {}
  return {
    startsAt: eventBound(start, "00:00"),
    endsAt: eventBound(end ?? (start?.length === 10 ? start : null), "23:59"),
    timeZone: timeZone ?? null,
  }
}

export async function syncNotion() {
  assert(process.env.NOTION_TOKEN, "NOTION_TOKEN is required.")
  return database().$transaction(
    async (transaction) => {
      const [{ acquired }] = await transaction.$queryRaw<
        { acquired: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(423001) AS acquired`
      if (!acquired) return { alreadyRunning: true }

      // Read all sources before changing any rows so a partial import cannot hide events.
      const { rows: hosts } = await loadRows(sources.hosts)
      const { rows: series } = await loadRows(sources.series)
      const { rows: events, properties } = await loadRows(sources.events)
      const {
        multi_select: { options: categories },
      } = readNotion(
        properties.get(sources.events[1].categories[0]),
        categoryOptions,
        "Events Categories options"
      )
      const categoryIds = new Set(categories.map(({ id }) => id))
      const hostIds = new Set(hosts.map((row) => row.notionId))
      const seriesIds = new Set(series.map((row) => row.notionId))

      for (const {
        name,
        type,
        description,
        displayPictures,
        ...row
      } of hosts) {
        const fields = {
          ...row,
          name: plainText(name),
          type: type?.name ?? null,
          description: plainText(description),
          displayPictureUrls: externalUrls(displayPictures),
        }
        await transaction.host.upsert({
          where: { notionId: row.notionId },
          create: fields,
          update: fields,
        })
      }
      for (const { name, hosts, ...row } of series) {
        const fields = { ...row, name: plainText(name) }
        const links = relationIds(hosts, hostIds)
        await transaction.eventSeries.upsert({
          where: { notionId: row.notionId },
          create: { ...fields, hosts: { connect: links } },
          update: { ...fields, hosts: { set: links } },
        })
      }
      for (const { id: notionId, name, color } of categories) {
        await transaction.eventCategory.upsert({
          where: { notionId },
          create: { notionId, name, color },
          update: { name, color },
        })
      }
      for (const {
        name,
        description,
        when,
        categories,
        type,
        coverImages,
        place,
        hosts,
        series,
        ...row
      } of events) {
        const activeSeries = series.filter(({ id }) => seriesIds.has(id))
        assert(
          activeSeries.length <= 1,
          `Event ${row.notionId} has multiple active series.`
        )
        const fields = {
          ...row,
          ...dateColumns(when),
          seriesId: activeSeries[0]?.id ?? null,
          name: plainText(name),
          description: plainText(description),
          type: type?.name ?? null,
          coverImageUrls: externalUrls(coverImages),
          // The object and all its children came from response.json().
          place:
            place === null ? Prisma.DbNull : (place as Prisma.InputJsonObject),
        }
        const hostLinks = relationIds(hosts, hostIds)
        const categoryLinks = categories.map(({ id }) => {
          assert(
            categoryIds.has(id),
            `Event ${row.notionId} has unknown category ${id}.`
          )
          return { notionId: id }
        })
        await transaction.event.upsert({
          where: { notionId: row.notionId },
          create: {
            ...fields,
            hosts: { connect: hostLinks },
            categories: { connect: categoryLinks },
          },
          update: {
            ...fields,
            hosts: { set: hostLinks },
            categories: { set: categoryLinks },
          },
        })
      }

      const deactivateMissing = (rows: { notionId: string }[]) => ({
        where: {
          hasNotionPage: true,
          notionId: { notIn: rows.map((row) => row.notionId) },
        },
        data: { hasNotionPage: false },
      })
      await transaction.host.updateMany(deactivateMissing(hosts))
      await transaction.eventSeries.updateMany(deactivateMissing(series))
      await transaction.event.updateMany(deactivateMissing(events))
      await transaction.eventCategory.deleteMany({
        where: { notionId: { notIn: [...categoryIds] } },
      })

      return {
        events: events.length,
        series: series.length,
        hosts: hosts.length,
      }
    },
    { timeout: 60000 }
  )
}
