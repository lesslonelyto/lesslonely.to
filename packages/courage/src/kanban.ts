import type { AgentEngine, SurfaceAdapter } from "@agent-engine/core"
import { NOTION_API_VERSION } from "./contract.ts"

/**
 * the Feature Requests Notion Kanban board for lesslonely.to:
 */
export const DEFAULT_FEATURE_REQUESTS_BOARD_ID =
  "437d87c5-7a36-80af-a8f6-dfd1efc01431"

export type PinnedKanbanPropertyIds = {
  readonly title?: string
  readonly status?: string
  readonly notes?: string
  readonly prUrl?: string
  readonly previewUrl?: string
}

export type KanbanSchema = {
  readonly inputId: string
  readonly dataSourceId: string
  readonly titleProperty: { readonly name: string; readonly id: string }
  readonly statusProperty: {
    readonly name: string
    readonly id: string
    readonly type: "status" | "select"
    readonly options: readonly string[]
  } | null
  readonly prUrlProperty: { readonly name: string; readonly id: string } | null
  readonly previewUrlProperty: {
    readonly name: string
    readonly id: string
  } | null
  readonly notesProperty: { readonly name: string; readonly id: string } | null
  readonly allProperties: readonly {
    readonly name: string
    readonly id: string
    readonly type: string
  }[]
}

export type FeatureRequestCard = {
  readonly pageId: string
  readonly title: string
  readonly status: string | null
  readonly url: string
  readonly notes: string
  readonly prUrl: string | null
  readonly previewUrl: string | null
  readonly lastEditedTime: string
}

export type FeatureRequestBuildPayload = {
  readonly pageId: string
  readonly dataSourceId: string
  readonly title: string
  readonly notionUrl: string
  readonly notes?: string
  readonly triggerStatus?: string
}

export type FeatureRequestsKanbanOptions = {
  readonly apiKey: string
  /** Either a Notion `data_source_id` or a `database_id` (auto-resolved via `GET /v1/databases/{id}` under 2026-12-01). */
  readonly boardId: string
  /** Optional explicit `data_source_id` when a Notion database container holds multiple data sources. */
  readonly dataSourceId?: string
  /** Optional pinned Notion property IDs to avoid name guessing. */
  readonly propertyIds?: PinnedKanbanPropertyIds
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
}

type RawPropSchema = {
  id?: string
  type?: string
  status?: { options?: Array<{ name?: string }> }
  select?: { options?: Array<{ name?: string }> }
}

type RawPageProp = {
  id?: string
  type?: string
  title?: Array<{ plain_text?: string }>
  rich_text?: Array<{ plain_text?: string }>
  status?: { name?: string } | null
  select?: { name?: string } | null
  url?: string | null
}

export function normalizeNotionUuid(raw: string): string {
  const hex = raw.replace(/-/g, "").trim().toLowerCase()
  if (/^[0-9a-f]{32}$/.test(hex)) {
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return raw.trim()
}

function plainText(parts: Array<{ plain_text?: string }> | undefined): string {
  return (parts ?? [])
    .map((p) => p.plain_text ?? "")
    .join("")
    .trim()
}

function findPropById(
  properties: Record<string, RawPageProp>,
  propId: string
): RawPageProp | undefined {
  for (const prop of Object.values(properties)) {
    if (prop?.id === propId) return prop
  }
  return undefined
}

/**
 * Notion `2026-12-01` compliant Kanban client:
 * - Resolves `database_id` -> `data_sources[0].id` (matching `lesslonely.to`'s `schema-inspect.ts`).
 * - Always passes `?filter_properties=` for every read property (required under `2026-12-01`).
 * - Supports server-side status filters, full cursor pagination, `archive_status: "active"`, `is_archived`,
 *   `request_status.type !== "incomplete"`, `429 Retry-After`, and parent-membership verification before writes.
 */
export class FeatureRequestsKanbanClient {
  readonly inputId: string
  private readonly explicitDataSourceId?: string
  private readonly pinnedIds: PinnedKanbanPropertyIds
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private cachedSchema: KanbanSchema | null = null

  constructor(private readonly options: FeatureRequestsKanbanOptions) {
    this.inputId = normalizeNotionUuid(options.boardId)
    this.explicitDataSourceId = options.dataSourceId
      ? normalizeNotionUuid(options.dataSourceId)
      : undefined
    this.pinnedIds = options.propertyIds ?? {}
    this.baseUrl = (options.baseUrl ?? "https://api.notion.com").replace(
      /\/+$/,
      ""
    )
    this.fetchImpl = options.fetchImpl ?? fetch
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
      const err = new Error(
        `Notion ${method} ${path.split("?")[0]} failed (${response.status}): ${detail.slice(0, 200)}`
      ) as Error & {
        status?: number
      }
      err.status = response.status
      throw err
    }
    return (await response.json()) as T
  }

  async inspectBoard(forceRefresh = false): Promise<KanbanSchema> {
    if (this.cachedSchema && !forceRefresh) return this.cachedSchema

    let dataSourceId = this.explicitDataSourceId ?? this.inputId
    let rawProps: Record<string, RawPropSchema> | undefined

    if (this.explicitDataSourceId) {
      const ds = await this.request<{
        id?: string
        properties?: Record<string, RawPropSchema>
      }>(`/v1/data_sources/${dataSourceId}`, "GET")
      rawProps = ds.properties
    } else {
      try {
        const ds = await this.request<{
          id?: string
          properties?: Record<string, RawPropSchema>
        }>(`/v1/data_sources/${dataSourceId}`, "GET")
        rawProps = ds.properties
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status !== 404 && status !== 400) throw error
        // Notion 2026-12-01: GET /v1/databases/{id} returns `data_sources: [{ id, name }]`
        const db = await this.request<{
          data_sources?: Array<{ id: string; name: string }>
        }>(`/v1/databases/${this.inputId}`, "GET")
        const sources = db.data_sources ?? []
        if (sources.length === 0) {
          throw new Error(
            `Notion database ${this.inputId} returned no data_sources. Share the database with your Notion integration.`
          )
        }
        if (sources.length > 1) {
          throw new Error(
            `Notion database ${this.inputId} has ${sources.length} data sources (${sources.map((s) => `${s.name}:${s.id}`).join(", ")}). Set kanbanDataSourceId explicitly.`
          )
        }
        dataSourceId = normalizeNotionUuid(sources[0]!.id)
        const ds = await this.request<{
          id?: string
          properties?: Record<string, RawPropSchema>
        }>(`/v1/data_sources/${dataSourceId}`, "GET")
        rawProps = ds.properties
      }
    }

    const entries = Object.entries(rawProps ?? {})
    const pick = (
      pinnedId: string | undefined,
      predicate: (name: string, prop: RawPropSchema) => boolean
    ) => {
      if (pinnedId) {
        const byId = entries.find(
          ([, prop]) =>
            prop.id === pinnedId ||
            decodeURIComponent(prop.id ?? "") === decodeURIComponent(pinnedId)
        )
        if (!byId)
          throw new Error(
            `Pinned Notion property ID '${pinnedId}' was not found on data source ${dataSourceId}.`
          )
        return byId
      }
      return entries.find(([name, prop]) => predicate(name, prop))
    }

    const titleEntry = pick(this.pinnedIds.title, (_n, p) => p.type === "title")
    if (!titleEntry || !titleEntry[1].id) {
      throw new Error(`Data source ${dataSourceId} has no title property.`)
    }

    const statusEntry =
      pick(
        this.pinnedIds.status,
        (n, p) => p.type === "status" && /status|stage|state/i.test(n)
      ) ??
      pick(undefined, (_n, p) => p.type === "status") ??
      pick(
        undefined,
        (n, p) => p.type === "select" && /status|stage|state|column/i.test(n)
      )

    const prUrlEntry = pick(
      this.pinnedIds.prUrl,
      (n, p) => p.type === "url" && /\bpr\b|pull\s*request|github/i.test(n)
    )
    const previewUrlEntry = pick(
      this.pinnedIds.previewUrl,
      (n, p) => p.type === "url" && /preview|staging|vercel|demo/i.test(n)
    )
    const notesEntry = pick(
      this.pinnedIds.notes,
      (n, p) =>
        p.type === "rich_text" && /note|desc|detail|summary|context/i.test(n)
    )

    let statusProperty: KanbanSchema["statusProperty"] = null
    if (
      statusEntry &&
      statusEntry[1].id &&
      (statusEntry[1].type === "status" || statusEntry[1].type === "select")
    ) {
      const sType = statusEntry[1].type
      const opts =
        sType === "status"
          ? (statusEntry[1].status?.options ?? [])
              .map((o) => o.name ?? "")
              .filter(Boolean)
          : (statusEntry[1].select?.options ?? [])
              .map((o) => o.name ?? "")
              .filter(Boolean)
      statusProperty = {
        name: statusEntry[0],
        id: statusEntry[1].id,
        type: sType,
        options: opts,
      }
    }

    this.cachedSchema = {
      inputId: this.inputId,
      dataSourceId,
      titleProperty: { name: titleEntry[0], id: titleEntry[1].id },
      statusProperty,
      prUrlProperty: prUrlEntry?.[1].id
        ? { name: prUrlEntry[0], id: prUrlEntry[1].id }
        : null,
      previewUrlProperty: previewUrlEntry?.[1].id
        ? { name: previewUrlEntry[0], id: previewUrlEntry[1].id }
        : null,
      notesProperty: notesEntry?.[1].id
        ? { name: notesEntry[0], id: notesEntry[1].id }
        : null,
      allProperties: entries.map(([name, prop]) => ({
        name,
        id: prop.id ?? "",
        type: prop.type ?? "unknown",
      })),
    }
    return this.cachedSchema
  }

  /** Verifies that configured trigger/in-progress status labels actually exist on the Notion board. */
  async validateStatusOptions(
    requiredOptions: readonly string[]
  ): Promise<KanbanSchema> {
    const schema = await this.inspectBoard(true)
    if (!schema.statusProperty) {
      throw new Error(
        `Notion Kanban ${schema.dataSourceId} has no status or select column.`
      )
    }
    const available = new Set(
      schema.statusProperty.options.map((o) => o.toLowerCase())
    )
    const missing = requiredOptions.filter(
      (opt) => !available.has(opt.toLowerCase())
    )
    if (missing.length > 0) {
      throw new Error(
        `Configured Kanban statuses [${missing.join(", ")}] do not exist on '${schema.statusProperty.name}'. Available: [${schema.statusProperty.options.join(", ")}].`
      )
    }
    return schema
  }

  private resolveValidatedStatus(
    schema: KanbanSchema,
    desired: string
  ): string {
    if (!schema.statusProperty) {
      throw new Error(
        `Kanban board ${schema.dataSourceId} has no status property.`
      )
    }
    const matched = schema.statusProperty.options.find(
      (o) => o.toLowerCase() === desired.trim().toLowerCase()
    )
    if (!matched) {
      throw new Error(
        `Unknown Kanban status '${desired}'. Allowed values on '${schema.statusProperty.name}': ${schema.statusProperty.options.join(", ")}.`
      )
    }
    return matched
  }

  async listCards(
    options: {
      readonly status?: string
      readonly statuses?: readonly string[]
      readonly query?: string
      readonly limit?: number
    } = {}
  ): Promise<FeatureRequestCard[]> {
    const schema = await this.inspectBoard()
    const limit = Math.max(1, Math.min(200, options.limit ?? 50))

    // Notion 2026-12-01 requires `filter_properties` on data source queries, otherwise only title is returned!
    const queryParams = new URLSearchParams()
    const propIds = [
      schema.titleProperty.id,
      schema.statusProperty?.id,
      schema.notesProperty?.id,
      schema.prUrlProperty?.id,
      schema.previewUrlProperty?.id,
    ].filter((id): id is string => Boolean(id))
    for (const id of propIds) {
      queryParams.append("filter_properties", decodeURIComponent(id))
    }

    // Build server-side status filter when filtering by exact status(es) so cards past row 100 are never missed
    const filterStatuses = [
      ...(options.status ? [options.status] : []),
      ...(options.statuses ?? []),
    ]
    let filter: Record<string, unknown> | undefined
    if (filterStatuses.length > 0 && schema.statusProperty) {
      const matched = filterStatuses
        .map((s) =>
          schema.statusProperty!.options.find(
            (o) => o.toLowerCase() === s.trim().toLowerCase()
          )
        )
        .filter((s): s is string => Boolean(s))
      if (matched.length === 0) return []
      const clause = (opt: string) =>
        schema.statusProperty!.type === "status"
          ? { property: schema.statusProperty!.name, status: { equals: opt } }
          : { property: schema.statusProperty!.name, select: { equals: opt } }
      filter =
        matched.length === 1 ? clause(matched[0]!) : { or: matched.map(clause) }
    }

    const cards: FeatureRequestCard[] = []
    let cursor: string | undefined
    const seenCursors = new Set<string>()

    do {
      const data = await this.request<{
        results: Array<{
          object?: string
          id: string
          url?: string
          is_archived?: boolean
          archived?: boolean
          in_trash?: boolean
          last_edited_time?: string
          properties?: Record<string, RawPageProp>
        }>
        has_more?: boolean
        next_cursor?: string | null
        request_status?: { type?: string }
      }>(
        `/v1/data_sources/${schema.dataSourceId}/query?${queryParams.toString()}`,
        "POST",
        {
          page_size: 100,
          archive_status: "active",
          ...(filter ? { filter } : {}),
          ...(cursor ? { start_cursor: cursor } : {}),
        }
      )

      if (data.request_status?.type === "incomplete") {
        throw new Error(
          `Notion data source query for ${schema.dataSourceId} returned incomplete results.`
        )
      }

      for (const page of data.results ?? []) {
        if (
          (page.object && page.object !== "page") ||
          page.is_archived ||
          page.archived ||
          page.in_trash
        )
          continue
        const props = page.properties ?? {}
        const titleProp =
          findPropById(props, schema.titleProperty.id) ??
          props[schema.titleProperty.name]
        const statusProp = schema.statusProperty
          ? (findPropById(props, schema.statusProperty.id) ??
            props[schema.statusProperty.name])
          : undefined
        const notesProp = schema.notesProperty
          ? (findPropById(props, schema.notesProperty.id) ??
            props[schema.notesProperty.name])
          : undefined
        const prProp = schema.prUrlProperty
          ? (findPropById(props, schema.prUrlProperty.id) ??
            props[schema.prUrlProperty.name])
          : undefined
        const previewProp = schema.previewUrlProperty
          ? (findPropById(props, schema.previewUrlProperty.id) ??
            props[schema.previewUrlProperty.name])
          : undefined

        const card: FeatureRequestCard = {
          pageId: page.id,
          title: plainText(titleProp?.title) || "(Untitled)",
          status: statusProp?.status?.name ?? statusProp?.select?.name ?? null,
          url: page.url ?? `https://www.notion.so/${page.id.replace(/-/g, "")}`,
          notes: plainText(notesProp?.rich_text),
          prUrl: prProp?.url ?? null,
          previewUrl: previewProp?.url ?? null,
          lastEditedTime: page.last_edited_time ?? "",
        }

        if (options.query?.trim()) {
          const q = options.query.trim().toLowerCase()
          if (
            !`${card.title} ${card.notes} ${card.status ?? ""}`
              .toLowerCase()
              .includes(q)
          ) {
            continue
          }
        }
        cards.push(card)
        if (cards.length >= limit) return cards
      }

      if (data.has_more) {
        if (!data.next_cursor || seenCursors.has(data.next_cursor)) {
          throw new Error(
            `Invalid or repeated pagination cursor on Notion data source ${schema.dataSourceId}.`
          )
        }
        seenCursors.add(data.next_cursor)
        cursor = data.next_cursor
      } else {
        cursor = undefined
      }
    } while (cursor)

    return cards
  }

  async createCard(input: {
    readonly title: string
    readonly description?: string
    readonly requestedBy?: string
    readonly status?: string
  }): Promise<FeatureRequestCard> {
    const schema = await this.inspectBoard()
    const cleanTitle = input.title.trim().slice(0, 200)
    if (!cleanTitle) throw new Error("Feature request title cannot be empty.")

    const properties: Record<string, unknown> = {
      [schema.titleProperty.id]: {
        title: [{ text: { content: cleanTitle } }],
      },
    }

    let resolvedStatus: string | null = null
    if (schema.statusProperty) {
      const desired = input.status ?? schema.statusProperty.options[0]
      if (desired) {
        resolvedStatus = this.resolveValidatedStatus(schema, desired)
        properties[schema.statusProperty.id] =
          schema.statusProperty.type === "status"
            ? { status: { name: resolvedStatus } }
            : { select: { name: resolvedStatus } }
      }
    }

    const combinedNotes = [
      input.requestedBy ? `Requested via WhatsApp by ${input.requestedBy}` : "",
      input.description?.trim() ?? "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 1_900)

    if (schema.notesProperty && combinedNotes) {
      properties[schema.notesProperty.id] = {
        rich_text: [{ text: { content: combinedNotes } }],
      }
    }

    const children = combinedNotes
      ? [
          {
            object: "block",
            type: "paragraph",
            paragraph: {
              rich_text: [{ type: "text", text: { content: combinedNotes } }],
            },
          },
        ]
      : undefined

    const created = await this.request<{
      id: string
      url?: string
      last_edited_time?: string
    }>("/v1/pages", "POST", {
      parent: { data_source_id: schema.dataSourceId },
      properties,
      ...(children ? { children } : {}),
    })

    return {
      pageId: created.id,
      title: cleanTitle,
      status: resolvedStatus,
      url:
        created.url ?? `https://www.notion.so/${created.id.replace(/-/g, "")}`,
      notes: combinedNotes,
      prUrl: null,
      previewUrl: null,
      lastEditedTime: created.last_edited_time ?? new Date().toISOString(),
    }
  }

  /** Verifies the target page belongs to this Kanban board before patching it. */
  async verifyPageBelongsToBoard(pageId: string): Promise<void> {
    const schema = await this.inspectBoard()
    const page = await this.request<{
      parent?: { type?: string; data_source_id?: string; database_id?: string }
    }>(`/v1/pages/${normalizeNotionUuid(pageId)}`, "GET")
    const parentDs = page.parent?.data_source_id
      ? normalizeNotionUuid(page.parent.data_source_id)
      : null
    const parentDb = page.parent?.database_id
      ? normalizeNotionUuid(page.parent.database_id)
      : null
    if (parentDs !== schema.dataSourceId && parentDb !== schema.inputId) {
      throw new Error(
        `Refusing to modify Notion page ${pageId}: page does not belong to Kanban board ${schema.dataSourceId}.`
      )
    }
  }

  async updateCard(input: {
    readonly pageId: string
    readonly status?: string
    readonly prUrl?: string
    readonly previewUrl?: string
    readonly notes?: string
    readonly skipParentCheck?: boolean
  }): Promise<{ readonly updatedFields: string[] }> {
    const schema = await this.inspectBoard()
    if (!input.skipParentCheck) {
      await this.verifyPageBelongsToBoard(input.pageId)
    }

    const properties: Record<string, unknown> = {}
    const updatedFields: string[] = []

    if (input.status) {
      const resolved = this.resolveValidatedStatus(schema, input.status)
      properties[schema.statusProperty!.id] =
        schema.statusProperty!.type === "status"
          ? { status: { name: resolved } }
          : { select: { name: resolved } }
      updatedFields.push("status")
    }
    if (input.prUrl) {
      if (!schema.prUrlProperty)
        throw new Error("Kanban board has no PR URL column configured.")
      properties[schema.prUrlProperty.id] = { url: input.prUrl }
      updatedFields.push("prUrl")
    }
    if (input.previewUrl) {
      if (!schema.previewUrlProperty)
        throw new Error("Kanban board has no Preview URL column configured.")
      properties[schema.previewUrlProperty.id] = { url: input.previewUrl }
      updatedFields.push("previewUrl")
    }
    if (input.notes) {
      if (!schema.notesProperty)
        throw new Error("Kanban board has no Notes column configured.")
      properties[schema.notesProperty.id] = {
        rich_text: [{ text: { content: input.notes.slice(0, 1_900) } }],
      }
      updatedFields.push("notes")
    }
    if (updatedFields.length === 0) {
      throw new Error("updateCard requires at least one field to update.")
    }

    await this.request(
      `/v1/pages/${normalizeNotionUuid(input.pageId)}`,
      "PATCH",
      { properties }
    )
    return { updatedFields }
  }
}

export type KanbanPollerOptions = {
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  readonly kanban: FeatureRequestsKanbanClient
  readonly opsChannelId: string
  readonly triggerStatuses?: readonly string[]
  /** Whether a Stage 2 PR worker is attached (controls card wording so Stage 1 never promises a PR prematurely). */
  readonly hasPrWorker?: boolean
  /** PR worker mode shown in confirmation card when `hasPrWorker` is true (`dry_run` vs `draft_pr`). */
  readonly prWorkerMode?: "dry_run" | "draft_pr"
  /** Number of unique admin votes required before kicking off a build (default 1; set 2 for multi-admin quorum on real Draft PRs). */
  readonly approvalQuorum?: number
  /** Maximum new cards dispatched in a single poll tick (prevents first-boot message bursts). Default: 3. */
  readonly maxDispatchesPerPoll?: number
  readonly now?: () => number
}

const DEFAULT_TRIGGER_STATUSES = [
  "Ready for Courage",
  "Ready for Bot",
  "Queued for Courage",
  "Selected for Courage",
]

/**
 * Single-flight, crash-safe Notion Kanban poller:
 * - Reserves proposal + dispatch row BEFORE sending (rolls back cleanly if send fails — zero orphans).
 * - Clears dispatch rows when a card leaves the trigger status so refining and re-queuing works cleanly.
 * - Caps per-tick dispatches to prevent first-boot bursts.
 */
export class KanbanDispatchPoller {
  private readonly triggerStatuses: readonly string[]
  private readonly triggerSet: Set<string>
  private readonly hasPrWorker: boolean
  private readonly prWorkerMode: "dry_run" | "draft_pr"
  private readonly approvalQuorum: number
  private readonly maxDispatchesPerPoll: number
  private readonly now: () => number
  private inFlight: Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> | null = null

  private constructor(private readonly options: KanbanPollerOptions) {
    this.triggerStatuses = options.triggerStatuses ?? DEFAULT_TRIGGER_STATUSES
    this.triggerSet = new Set(
      this.triggerStatuses.map((s) => s.trim().toLowerCase())
    )
    this.hasPrWorker = options.hasPrWorker === true
    this.prWorkerMode = options.prWorkerMode ?? "dry_run"
    this.approvalQuorum = Math.max(1, options.approvalQuorum ?? 1)
    this.maxDispatchesPerPoll = options.maxDispatchesPerPoll ?? 3
    this.now = options.now ?? Date.now
  }

  static async open(
    options: KanbanPollerOptions
  ): Promise<KanbanDispatchPoller> {
    await options.engine.database.exec(`
      CREATE TABLE IF NOT EXISTS lesslonely_kanban_dispatched (
        page_id TEXT PRIMARY KEY,
        trigger_status TEXT NOT NULL,
        proposal_id TEXT NOT NULL,
        dispatched_at INTEGER NOT NULL
      ) STRICT;
    `)
    return new KanbanDispatchPoller(options)
  }

  pollOnce(): Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.runPoll().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async runPoll(): Promise<{
    readonly dispatched: string[]
    readonly cleared: number
  }> {
    const schema = await this.options.kanban.inspectBoard()
    const readyCards = await this.options.kanban.listCards({
      statuses: this.triggerStatuses,
      limit: 100,
    })
    const readyIds = new Set(readyCards.map((c) => c.pageId))

    // Clear dispatch rows for cards that left the trigger column so re-queuing later works cleanly
    const tracked = await this.options.engine.database.all<{ page_id: string }>(
      "SELECT page_id FROM lesslonely_kanban_dispatched"
    )
    let cleared = 0
    for (const row of tracked) {
      if (!readyIds.has(row.page_id)) {
        await this.options.engine.database.run(
          "DELETE FROM lesslonely_kanban_dispatched WHERE page_id = ?",
          row.page_id
        )
        cleared += 1
      }
    }

    const dispatched: string[] = []

    for (const card of readyCards) {
      if (dispatched.length >= this.maxDispatchesPerPoll) break
      const statusNorm = (card.status ?? "").trim().toLowerCase()
      if (!statusNorm || !this.triggerSet.has(statusNorm)) continue

      const existing = await this.options.engine.database.get<{
        proposal_id: string
      }>(
        "SELECT proposal_id FROM lesslonely_kanban_dispatched WHERE page_id = ?",
        card.pageId
      )
      if (existing) continue

      // Reserve proposal + dispatch row BEFORE sending so concurrent ticks / crashes never create duplicates
      const proposal =
        await this.options.engine.proposals.create<FeatureRequestBuildPayload>({
          kind: "feature_request_build",
          channelId: this.options.opsChannelId,
          summary: `Feature request: ${card.title}`,
          payload: {
            pageId: card.pageId,
            dataSourceId: schema.dataSourceId,
            title: card.title,
            notionUrl: card.url,
            notes: card.notes || undefined,
            triggerStatus: card.status ?? undefined,
          },
          requiredRoles: ["admin", "organizer"],
          requesterId: "system:notion-kanban",
        })

      const reserved = await this.options.engine.database.runCounted(
        `INSERT OR IGNORE INTO lesslonely_kanban_dispatched (page_id, trigger_status, proposal_id, dispatched_at)
         VALUES (?, ?, ?, ?)`,
        card.pageId,
        statusNorm,
        proposal.id,
        this.now()
      )
      if (reserved === 0) {
        await this.options.engine.proposals.markPostFailed(
          proposal.id,
          "Duplicate poll reservation skipped."
        )
        continue
      }

      const useQuorumPoll =
        this.hasPrWorker &&
        this.approvalQuorum >= 2 &&
        Boolean(this.options.surface.sendPoll)
      const actionLine = useQuorumPoll
        ? `Vote below — needs ${this.approvalQuorum} organizers to start a ${this.prWorkerMode === "draft_pr" ? "Draft PR" : "local dry run"}.`
        : this.hasPrWorker
          ? this.prWorkerMode === "draft_pr"
            ? "Tap 👍 and I'll start a Draft PR targeting staging, or 👎 to skip."
            : "Tap 👍 and I'll kick off a local dry run (nothing pushed), or 👎 to skip."
          : "Tap 👍 to record approval (Stage 1, build worker not attached yet), or 👎 to skip."

      const noteSnippet = card.notes ? card.notes.trim().slice(0, 320) : ""
      const msgText = [
        `📋 *Ready on the roadmap:* ${card.title}`,
        noteSnippet || null,
        card.url,
        actionLine,
      ]
        .filter(Boolean)
        .join("\n\n")

      try {
        const sent = await this.options.surface.sendMessage({
          channelId: this.options.opsChannelId,
          text: msgText,
        })
        await this.options.engine.interactive.bindMessageContext({
          channelId: this.options.opsChannelId,
          messageId: sent.messageId,
          kind: "kanban_card",
          entityId: card.pageId,
          label: card.title,
          metadata: {
            status: card.status,
            notionUrl: card.url,
            proposalId: proposal.id,
          },
        })
        let quorumPollPosted = false
        if (useQuorumPoll) {
          const posted = await this.options.engine.interactive
            .postActionPoll(this.options.surface, {
              channelId: this.options.opsChannelId,
              kind: "lesslonely:kanban_build_vote",
              question: `${card.title.slice(0, 56)} (${this.approvalQuorum} votes needed)`,
              options: [
                {
                  label:
                    this.prWorkerMode === "draft_pr"
                      ? "Approve & open Draft PR"
                      : "Approve & dry run",
                  action: "approve_build",
                },
                { label: "Skip for now", action: "skip" },
              ],
              payload: {
                pageId: card.pageId,
                title: card.title,
                notionUrl: card.url,
                notes: card.notes || undefined,
                proposalId: proposal.id,
              },
              requiredRoles: ["admin", "organizer"],
              singleUse: true,
              policy: {
                mode: "quorum",
                quorum: this.approvalQuorum,
                vetoAction: "skip",
                vetoQuorum: 1,
              },
            })
            .catch(() => null)
          quorumPollPosted = Boolean(posted)
        }
        // Only attach direct 👍 proposal reaction when no multi-admin quorum Poll was posted (prevents 1-tap quorum bypass!)
        if (!quorumPollPosted) {
          await this.options.engine.proposals.attachSurfaceMessage(
            proposal.id,
            sent.messageId
          )
        }
        dispatched.push(card.pageId)
      } catch (error) {
        // Clean up reservation & mark proposal failed so no orphan stays in listPending()
        await this.options.engine.proposals.markPostFailed(
          proposal.id,
          error instanceof Error ? error.message : String(error)
        )
        await this.options.engine.database.run(
          "DELETE FROM lesslonely_kanban_dispatched WHERE page_id = ? AND proposal_id = ?",
          card.pageId,
          proposal.id
        )
        throw error
      }
    }

    return { dispatched, cleared }
  }
}
