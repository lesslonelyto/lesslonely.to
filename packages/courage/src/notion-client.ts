import {
  LESSLONELY_GET_INVOLVED_SOURCE,
  LESSLONELY_NOTION_SOURCES,
  NOTION_API_VERSION,
  type LessLonelySourceKey,
  type NotionPropertyType,
} from "./contract.ts"

export type NotionEventSummary = {
  readonly notionId: string
  readonly name: string
  readonly description: string
  readonly startsAt: string | null
  readonly endsAt: string | null
  readonly url: string | null
  readonly placeName: string | null
  readonly placeLat: number | null
  readonly placeLon: number | null
  readonly hasPlace: boolean
  readonly hasCoverImage: boolean
  readonly priceMin: number | null
  readonly priceMax: number | null
  readonly categories: readonly string[]
  readonly type: string | null
  readonly hostIds: readonly string[]
  readonly seriesId: string | null
}

export type NotionHostSummary = {
  readonly notionId: string
  readonly name: string
  readonly type: string | null
  readonly description: string
  readonly instagramUrl: string | null
  readonly lumaCalendarUrl: string | null
  readonly websiteUrl: string | null
}

export type NotionSeriesSummary = {
  readonly notionId: string
  readonly name: string
  readonly description: string
  readonly hostIds: readonly string[]
  readonly eventIds: readonly string[]
}

export type GetInvolvedSubmission = {
  readonly notionId: string
  readonly notionUrl: string
  readonly respondentName: string
  readonly status: string | null
  readonly involvementTypes: readonly string[]
  readonly gatheringName: string
  readonly url: string | null
  readonly contact: string
  readonly contactEmail: string | null
  readonly contactPhone: string | null
  readonly lastEditedTime: string | null
  readonly createdTime: string | null
  readonly details: SubmissionDetails
}

export type SchemaDriftIssue = {
  readonly source: LessLonelySourceKey
  readonly field: string
  readonly issue: string
}

export type NotionClientOptions = {
  readonly apiKey: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  /** Optional override data source ID for `Get Involved Form Submissions` (e.g. a private Notion Sandbox copy). */
  readonly getInvolvedDataSourceId?: string
}

/** Sign-up answers that only some copies of the database have columns for. Missing columns are skipped. */
export type SubmissionDetails = {
  readonly about?: string
  readonly days?: readonly string[]
  readonly timeOfDay?: readonly string[]
  readonly gatheringFrequency?: string
  readonly supportFrequency?: string
  readonly anythingElse?: string
  readonly source?: "Form" | "WhatsApp"
}

const DETAIL_COLUMNS = {
  about: ["About the Gathering", "rich_text"],
  days: ["Days", "multi_select"],
  timeOfDay: ["Time of Day", "multi_select"],
  gatheringFrequency: ["Gathering Frequency", "select"],
  supportFrequency: ["Support Frequency", "select"],
  anythingElse: ["Anything Else", "rich_text"],
  source: ["Source", "select"],
} as const satisfies Record<
  keyof SubmissionDetails,
  readonly [name: string, type: NotionPropertyType]
>

type RawNotionProp = {
  id?: string
  type?: string
  title?: { plain_text?: string }[]
  rich_text?: { plain_text?: string }[]
  date?: { start?: string; end?: string } | null
  multi_select?: { name?: string }[]
  select?: { name?: string } | null
  status?: { name?: string } | null
  relation?: { id?: string }[]
  files?: Array<{ name?: string }>
  url?: string | null
  email?: string | null
  phone_number?: string | null
  number?: number | null
  place?: { name?: string; address?: string; lat?: number; lon?: number } | null
}

function findPropById(
  properties: Record<string, RawNotionProp>,
  propertyId: string
): RawNotionProp | undefined {
  for (const prop of Object.values(properties)) {
    if (prop?.id === propertyId) return prop
  }
  return undefined
}

function readPlainText(parts: { plain_text?: string }[] | undefined): string {
  return (parts ?? [])
    .map((p) => p.plain_text ?? "")
    .join("")
    .trim()
}

function readDetails(
  properties: Record<string, RawNotionProp>
): SubmissionDetails {
  const text = (name: string) =>
    readPlainText(properties[name]?.rich_text) || undefined
  const one = (name: string) => properties[name]?.select?.name || undefined
  const many = (name: string) => {
    const names = (properties[name]?.multi_select ?? [])
      .map((option) => option.name ?? "")
      .filter(Boolean)
    return names.length > 0 ? names : undefined
  }
  const source = one(DETAIL_COLUMNS.source[0])
  return {
    about: text(DETAIL_COLUMNS.about[0]),
    days: many(DETAIL_COLUMNS.days[0]),
    timeOfDay: many(DETAIL_COLUMNS.timeOfDay[0]),
    gatheringFrequency: one(DETAIL_COLUMNS.gatheringFrequency[0]),
    supportFrequency: one(DETAIL_COLUMNS.supportFrequency[0]),
    anythingElse: text(DETAIL_COLUMNS.anythingElse[0]),
    source: source === "Form" || source === "WhatsApp" ? source : undefined,
  }
}

/**
 * Notion API `2026-12-01` client mirroring `lesslonely.to`'s `sync.ts` conventions:
 * passes `filter_properties`, `archive_status: "active"`, `is_archived`, cursor loop detection,
 * `request_status.type !== "incomplete"`, and `429 Retry-After` backoff.
 */
export class LessLonelyNotionClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  readonly getInvolvedDataSourceId: string
  private cachedGetInvolvedUrl: Promise<string | null> | null = null
  private cachedGetInvolvedProps: Record<string, string> | null = null

  constructor(private readonly options: NotionClientOptions) {
    this.baseUrl = (options.baseUrl ?? "https://api.notion.com").replace(
      /\/+$/,
      ""
    )
    this.fetchImpl = options.fetchImpl ?? fetch
    this.getInvolvedDataSourceId =
      options.getInvolvedDataSourceId?.trim() ||
      LESSLONELY_GET_INVOLVED_SOURCE.sourceId
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST" | "PATCH",
    body?: unknown,
    retries = 2
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        "notion-version": NOTION_API_VERSION,
        "content-type": "application/json",
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    })
    if ((response.status === 429 || response.status === 529) && retries > 0) {
      const waitSec = Math.min(
        5,
        Math.max(1, Number(response.headers.get("Retry-After")) || 1)
      )
      await new Promise((r) => setTimeout(r, waitSec * 1_000))
      return this.request<T>(path, method, body, retries - 1)
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw new Error(
        `Notion ${method} ${path.split("?")[0]} failed (${response.status}): ${detail.slice(0, 200)}`
      )
    }
    return (await response.json()) as T
  }

  private async queryAllPages(
    sourceId: string,
    propertyIds: readonly string[],
    pageSize = 100
  ): Promise<
    Array<{
      id: string
      url?: string
      lastEditedTime?: string
      createdTime?: string
      properties: Record<string, RawNotionProp>
    }>
  > {
    const query = new URLSearchParams()
    for (const id of propertyIds) {
      query.append("filter_properties", decodeURIComponent(id))
    }

    const results: Array<{
      id: string
      url?: string
      lastEditedTime?: string
      createdTime?: string
      properties: Record<string, RawNotionProp>
    }> = []
    let cursor: string | undefined
    const seenCursors = new Set<string>()

    do {
      const data = await this.request<{
        results: Array<{
          object?: string
          id: string
          url?: string
          last_edited_time?: string
          created_time?: string
          is_archived?: boolean
          archived?: boolean
          in_trash?: boolean
          properties: Record<string, RawNotionProp>
        }>
        has_more?: boolean
        next_cursor?: string | null
        request_status?: { type?: string }
      }>(`/v1/data_sources/${sourceId}/query?${query.toString()}`, "POST", {
        page_size: pageSize,
        archive_status: "active",
        ...(cursor ? { start_cursor: cursor } : {}),
      })

      if (data.request_status?.type === "incomplete") {
        throw new Error(
          `Notion query for ${sourceId} returned incomplete results.`
        )
      }

      for (const item of data.results ?? []) {
        if (
          (item.object && item.object !== "page") ||
          item.is_archived ||
          item.archived ||
          item.in_trash
        )
          continue
        results.push({
          id: item.id,
          url: item.url,
          lastEditedTime: item.last_edited_time,
          createdTime: item.created_time,
          properties: item.properties ?? {},
        })
      }

      if (data.has_more) {
        if (!data.next_cursor || seenCursors.has(data.next_cursor)) {
          throw new Error(
            `Invalid or repeated cursor in Notion query for ${sourceId}.`
          )
        }
        seenCursors.add(data.next_cursor)
        cursor = data.next_cursor
      } else {
        cursor = undefined
      }
    } while (cursor)

    return results
  }

  async listEvents(): Promise<NotionEventSummary[]> {
    const spec = LESSLONELY_NOTION_SOURCES.events
    const f = spec.fields
    const pages = await this.queryAllPages(spec.sourceId, [
      f.name[0],
      f.description[0],
      f.when[0],
      f.series[0],
      f.hosts[0],
      f.coverImages[0],
      f.url[0],
      f.place[0],
      f.priceMin[0],
      f.priceMax[0],
      f.categories[0],
      f.type[0],
    ])
    return pages.map((page) => {
      const p = page.properties
      const when = findPropById(p, f.when[0])?.date
      const place = findPropById(p, f.place[0])?.place
      const hostIds = (findPropById(p, f.hosts[0])?.relation ?? [])
        .map((r) => r.id ?? "")
        .filter(Boolean)
      const seriesIds = (findPropById(p, f.series[0])?.relation ?? [])
        .map((r) => r.id ?? "")
        .filter(Boolean)
      const coverFiles = findPropById(p, f.coverImages[0])?.files ?? []
      return {
        notionId: page.id,
        name: readPlainText(findPropById(p, f.name[0])?.title),
        description: readPlainText(
          findPropById(p, f.description[0])?.rich_text
        ),
        startsAt: when?.start ?? null,
        endsAt: when?.end ?? null,
        url: findPropById(p, f.url[0])?.url ?? null,
        placeName: place?.name ?? place?.address ?? null,
        placeLat: typeof place?.lat === "number" ? place.lat : null,
        placeLon: typeof place?.lon === "number" ? place.lon : null,
        hasPlace: Boolean(
          place &&
          (place.name ||
            place.address ||
            (typeof place.lat === "number" && typeof place.lon === "number"))
        ),
        hasCoverImage: coverFiles.length > 0,
        priceMin: findPropById(p, f.priceMin[0])?.number ?? null,
        priceMax: findPropById(p, f.priceMax[0])?.number ?? null,
        categories: (findPropById(p, f.categories[0])?.multi_select ?? [])
          .map((c) => c.name ?? "")
          .filter(Boolean),
        type: findPropById(p, f.type[0])?.select?.name ?? null,
        hostIds,
        seriesId: seriesIds[0] ?? null,
      }
    })
  }

  async listSeries(): Promise<NotionSeriesSummary[]> {
    const spec = LESSLONELY_NOTION_SOURCES.series
    const f = spec.fields
    const pages = await this.queryAllPages(spec.sourceId, [
      f.name[0],
      f.description[0],
      f.hosts[0],
      f.events[0],
    ])
    return pages.map((page) => {
      const p = page.properties
      return {
        notionId: page.id,
        name: readPlainText(findPropById(p, f.name[0])?.title),
        description: readPlainText(
          findPropById(p, f.description[0])?.rich_text
        ),
        hostIds: (findPropById(p, f.hosts[0])?.relation ?? [])
          .map((r) => r.id ?? "")
          .filter(Boolean),
        eventIds: (findPropById(p, f.events[0])?.relation ?? [])
          .map((r) => r.id ?? "")
          .filter(Boolean),
      }
    })
  }

  private async resolveGetInvolvedPropIds(
    dataSourceId: string
  ): Promise<Record<string, string>> {
    if (dataSourceId === LESSLONELY_GET_INVOLVED_SOURCE.sourceId) {
      const f = LESSLONELY_GET_INVOLVED_SOURCE.fields
      return {
        respondentName: f.respondentName[0],
        status: f.status[0],
        involvementTypes: f.involvementTypes[0],
        gatheringName: f.gatheringName[0],
        url: f.url[0],
        contact: f.contact[0],
        contactEmail: f.contactEmail[0],
        contactPhone: f.contactPhone[0],
      }
    }
    if (this.cachedGetInvolvedProps) return this.cachedGetInvolvedProps
    const meta = await this.request<{
      properties?: Record<string, { id?: string; type?: string }>
    }>(`/v1/data_sources/${dataSourceId}`, "GET")
    const entries = Object.entries(meta.properties ?? {})
    const pick = (nameRe: RegExp, type?: string) =>
      entries.find(
        ([n, p]) => (!type || p.type === type) && nameRe.test(n)
      )?.[1]?.id ?? ""
    const resolved: Record<string, string> = {
      respondentName:
        entries.find(([, p]) => p.type === "title")?.[1]?.id ?? "title",
      status: pick(/status/i, "status") || pick(/status/i, "select"),
      involvementTypes: pick(/involvement|type/i, "multi_select"),
      gatheringName:
        pick(/^name of.*gathering|gathering name/i, "rich_text") ||
        pick(/gathering/i, "rich_text"),
      url: pick(/url|link/i, "url"),
      contact: pick(/^contact$/i, "rich_text"),
      contactEmail: pick(/email/i, "email"),
      contactPhone: pick(/phone/i, "phone_number"),
      ...Object.fromEntries(
        Object.entries(DETAIL_COLUMNS).map(([key, [column, type]]) => [
          `detail:${key}`,
          meta.properties?.[column]?.type === type
            ? (meta.properties[column]?.id ?? "")
            : "",
        ])
      ),
    }
    this.cachedGetInvolvedProps = resolved
    return resolved
  }

  /** Link to the sign-ups database, for people who would rather work in Notion. */
  getInvolvedUrl(): Promise<string | null> {
    this.cachedGetInvolvedUrl ??= this.request<{
      parent?: { database_id?: string }
    }>(`/v1/data_sources/${this.getInvolvedDataSourceId}`, "GET").then(
      ({ parent }) =>
        parent?.database_id
          ? `https://www.notion.so/${parent.database_id.replace(/-/g, "")}`
          : null,
      (err) => {
        this.cachedGetInvolvedUrl = null
        throw err
      }
    )
    return this.cachedGetInvolvedUrl
  }

  async listGetInvolvedSubmissions(
    overrideDataSourceId?: string
  ): Promise<GetInvolvedSubmission[]> {
    const dsId = overrideDataSourceId?.trim() || this.getInvolvedDataSourceId
    const ids = await this.resolveGetInvolvedPropIds(dsId)
    const propIds = Object.values(ids).filter(Boolean)
    const pages = await this.queryAllPages(dsId, propIds)
    return pages.map((page) => {
      const p = page.properties
      const statusProp = ids.status ? findPropById(p, ids.status) : undefined
      return {
        notionId: page.id,
        notionUrl:
          page.url ?? `https://www.notion.so/${page.id.replace(/-/g, "")}`,
        respondentName: readPlainText(
          findPropById(p, ids.respondentName!)?.title
        ),
        status: statusProp?.status?.name ?? statusProp?.select?.name ?? null,
        involvementTypes: (ids.involvementTypes
          ? (findPropById(p, ids.involvementTypes)?.multi_select ?? [])
          : []
        )
          .map((t) => t.name ?? "")
          .filter(Boolean),
        gatheringName: ids.gatheringName
          ? readPlainText(findPropById(p, ids.gatheringName)?.rich_text)
          : "",
        url: ids.url ? (findPropById(p, ids.url)?.url ?? null) : null,
        contact: ids.contact
          ? readPlainText(findPropById(p, ids.contact)?.rich_text)
          : "",
        contactEmail: ids.contactEmail
          ? (findPropById(p, ids.contactEmail)?.email ?? null)
          : null,
        contactPhone: ids.contactPhone
          ? (findPropById(p, ids.contactPhone)?.phone_number ?? null)
          : null,
        lastEditedTime: page.lastEditedTime ?? null,
        createdTime: page.createdTime ?? null,
        details: readDetails(p),
      }
    })
  }

  async listHosts(): Promise<NotionHostSummary[]> {
    const spec = LESSLONELY_NOTION_SOURCES.hosts
    const f = spec.fields
    const pages = await this.queryAllPages(spec.sourceId, [
      f.name[0],
      f.type[0],
      f.description[0],
      f.instagramUrl[0],
      f.lumaCalendarUrl[0],
      f.websiteUrl[0],
    ])
    return pages.map((page) => {
      const p = page.properties
      return {
        notionId: page.id,
        name: readPlainText(findPropById(p, f.name[0])?.title),
        type: findPropById(p, f.type[0])?.select?.name ?? null,
        description: readPlainText(
          findPropById(p, f.description[0])?.rich_text
        ),
        instagramUrl: findPropById(p, f.instagramUrl[0])?.url ?? null,
        lumaCalendarUrl: findPropById(p, f.lumaCalendarUrl[0])?.url ?? null,
        websiteUrl: findPropById(p, f.websiteUrl[0])?.url ?? null,
      }
    })
  }

  async checkSchemas(): Promise<{
    readonly ok: boolean
    readonly issues: SchemaDriftIssue[]
  }> {
    const issues: SchemaDriftIssue[] = []
    for (const [key, contract] of Object.entries(LESSLONELY_NOTION_SOURCES) as [
      LessLonelySourceKey,
      (typeof LESSLONELY_NOTION_SOURCES)[LessLonelySourceKey],
    ][]) {
      const meta = await this.request<{
        properties?: Record<string, { id?: string; type?: string }>
      }>(`/v1/data_sources/${contract.sourceId}`, "GET")
      const props = Object.values(meta.properties ?? {})
      for (const [fieldName, [propId, expectedType]] of Object.entries(
        contract.fields
      )) {
        const found = props.find((p) => p.id === propId)
        if (!found) {
          issues.push({
            source: key,
            field: fieldName,
            issue: `Missing property id '${propId}'`,
          })
        } else if (found.type !== expectedType) {
          issues.push({
            source: key,
            field: fieldName,
            issue: `Expected type '${expectedType}', found '${found.type ?? "unknown"}'`,
          })
        }
      }
    }
    return { ok: issues.length === 0, issues }
  }

  async updatePageApproval(input: {
    readonly pageId: string
    readonly statusPropertyName: string
    readonly statusPropertyType?: "status" | "select"
    readonly statusValue: string
    readonly notesPropertyName?: string
    readonly notes?: string
    /** When provided, verifies the target page actually belongs to this data source before patching. */
    readonly expectedDataSourceId?: string
  }): Promise<void> {
    if (input.expectedDataSourceId) {
      const page = await this.request<{
        parent?: { data_source_id?: string; database_id?: string }
      }>(`/v1/pages/${input.pageId}`, "GET")
      const norm = (id: string | undefined) =>
        (id ?? "").replace(/-/g, "").toLowerCase()
      const parentDs = norm(page.parent?.data_source_id)
      const parentDb = norm(page.parent?.database_id)
      const expected = norm(input.expectedDataSourceId)
      if (parentDs !== expected && parentDb !== expected) {
        throw new Error(
          `Page ${input.pageId} does not belong to configured data source ${input.expectedDataSourceId}.`
        )
      }
    }
    const properties: Record<string, unknown> = {}
    if (input.statusPropertyType === "select") {
      properties[input.statusPropertyName] = {
        select: { name: input.statusValue },
      }
    } else {
      properties[input.statusPropertyName] = {
        status: { name: input.statusValue },
      }
    }
    if (input.notesPropertyName && input.notes) {
      properties[input.notesPropertyName] = {
        rich_text: [{ text: { content: input.notes.slice(0, 1_900) } }],
      }
    }
    await this.request(`/v1/pages/${input.pageId}`, "PATCH", { properties })
  }

  /**
   * Creates a `Pending` submission row inside a sandbox/configured Get Involved Notion data source.
   * Refuses writes to the production `One Less Lonely Winter` Get Involved source unless `allowProductionWrite` is explicitly true.
   */
  async createGetInvolvedSubmission(input: {
    readonly respondentName: string
    readonly gatheringName?: string
    readonly involvementTypes?: readonly string[]
    readonly url?: string | null
    readonly email?: string | null
    readonly phone?: string | null
    readonly statusValue?: string
    readonly details?: SubmissionDetails
    readonly overrideDataSourceId?: string
    readonly allowProductionWrite?: boolean
  }): Promise<{ readonly pageId: string; readonly notionUrl: string }> {
    const dsId =
      input.overrideDataSourceId?.trim() || this.getInvolvedDataSourceId
    const norm = (id: string) => id.replace(/-/g, "").toLowerCase()
    if (
      !input.allowProductionWrite &&
      norm(dsId) === norm(LESSLONELY_GET_INVOLVED_SOURCE.sourceId)
    ) {
      throw new Error(
        "Refusing to create a Get Involved row directly in the production Notion data source."
      )
    }

    const meta = await this.request<{
      properties?: Record<string, { id?: string; type?: string }>
    }>(`/v1/data_sources/${dsId}`, "GET")
    const entries = Object.entries(meta.properties ?? {})
    const findProp = (nameRe: RegExp, type?: string) =>
      entries.find(([n, p]) => (!type || p.type === type) && nameRe.test(n))

    const properties: Record<string, unknown> = {}
    const titleEntry = entries.find(([, p]) => p.type === "title")
    if (titleEntry) {
      properties[titleEntry[0]] = {
        title: [{ text: { content: input.respondentName.slice(0, 200) } }],
      }
    }
    const statusEntry =
      findProp(/status/i, "status") ?? findProp(/status/i, "select")
    if (statusEntry) {
      const statusName = input.statusValue ?? "Pending"
      properties[statusEntry[0]] =
        statusEntry[1].type === "select"
          ? { select: { name: statusName } }
          : { status: { name: statusName } }
    }
    const gatheringEntry =
      findProp(/^name of.*gathering|gathering name/i, "rich_text") ??
      findProp(/gathering/i, "rich_text")
    if (gatheringEntry && input.gatheringName?.trim()) {
      properties[gatheringEntry[0]] = {
        rich_text: [
          { text: { content: input.gatheringName.trim().slice(0, 500) } },
        ],
      }
    }
    const typesEntry = findProp(/involvement|type/i, "multi_select")
    if (
      typesEntry &&
      input.involvementTypes &&
      input.involvementTypes.length > 0
    ) {
      properties[typesEntry[0]] = {
        multi_select: input.involvementTypes
          .map((t) => t.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 6)
          .map((name) => ({ name })),
      }
    }
    const urlEntry = findProp(/url|link/i, "url")
    if (urlEntry && input.url && /^https?:\/\//i.test(input.url)) {
      properties[urlEntry[0]] = { url: input.url.slice(0, 500) }
    }
    const emailEntry = findProp(/email/i, "email")
    if (emailEntry && input.email?.trim()) {
      properties[emailEntry[0]] = { email: input.email.trim().slice(0, 200) }
    }
    const phoneEntry = findProp(/phone/i, "phone_number")
    if (phoneEntry && input.phone?.trim()) {
      properties[phoneEntry[0]] = {
        phone_number: input.phone.trim().slice(0, 50),
      }
    }

    for (const [key, [column, type]] of Object.entries(DETAIL_COLUMNS)) {
      const value = input.details?.[key as keyof SubmissionDetails]
      if (
        !value ||
        value.length === 0 ||
        meta.properties?.[column]?.type !== type
      )
        continue
      const names = (typeof value === "string" ? [value] : value).map(
        (name) => ({ name: name.slice(0, 80) })
      )
      properties[column] =
        type === "rich_text"
          ? {
              rich_text: [{ text: { content: String(value).slice(0, 1_900) } }],
            }
          : type === "select"
            ? { select: names[0] }
            : { multi_select: names }
    }

    const created = await this.request<{ id: string; url?: string }>(
      "/v1/pages",
      "POST",
      {
        parent: { data_source_id: dsId },
        properties,
      }
    )
    return {
      pageId: created.id,
      notionUrl:
        created.url ?? `https://www.notion.so/${created.id.replace(/-/g, "")}`,
    }
  }
}
