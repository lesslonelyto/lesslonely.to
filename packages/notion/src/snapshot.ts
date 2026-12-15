import assert from "node:assert/strict"
import {
  NOTION_API_VERSION,
  NOTION_SOURCES,
  type NotionSourceKey,
} from "./contract.ts"
import { validateDataSourceSchema } from "./schema-check.ts"

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])

/**
 * Safety lock preventing local bootstrap commands from accidentally writing to
 * Staging or Production databases unless --allow-remote is explicitly passed.
 */
export function assertLocalDatabaseUrl(
  databaseUrl: string | undefined,
  options?: { allowRemote?: boolean }
): URL {
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required. Copy .env.example to .env.local and start local PostgreSQL (mise run postgres)."
    )
  }

  let parsed: URL
  try {
    parsed = new URL(databaseUrl)
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL connection URL.")
  }

  if (!options?.allowRemote && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to run notion:bootstrap against non-local database host "${parsed.hostname}". Pass --allow-remote only when intentionally targeting a remote environment.`
    )
  }

  return parsed
}

export type NotionSourceSnapshot = {
  sourceId: string
  schema: {
    object: "data_source"
    properties: Record<string, Record<string, unknown>>
  }
  pages: unknown[]
}

export type NotionSnapshot = {
  version: 1
  capturedAt: string
  apiVersion: string
  sources: Record<NotionSourceKey, NotionSourceSnapshot>
}

async function fetchJson(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  body?: Record<string, unknown>
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_API_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  })
  assert(response.ok, `Notion request ${url} failed (HTTP ${response.status}).`)
  return response.json()
}

/**
 * Captures a sanitized snapshot of all three mapped Notion data sources.
 * Only properties declared in NOTION_SOURCES are retained — unmapped/private
 * Notion columns are never queried or written into the snapshot.
 */
export async function captureNotionSnapshot(options: {
  token: string
  fetchImpl?: typeof fetch
  now?: () => Date
}): Promise<NotionSnapshot> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const capturedAt = (options.now ?? (() => new Date()))().toISOString()

  const sources = {} as Record<NotionSourceKey, NotionSourceSnapshot>

  for (const key of Object.keys(NOTION_SOURCES) as NotionSourceKey[]) {
    const contract = NOTION_SOURCES[key]
    const rawSchema = await fetchJson(
      `https://api.notion.com/v1/data_sources/${contract.sourceId}`,
      options.token,
      fetchImpl
    )
    const validation = validateDataSourceSchema(key, rawSchema)
    assert(
      validation.ok,
      `Cannot capture snapshot because ${contract.label} failed schema validation:\n${validation.findings
        .filter((f) => f.severity === "breaking")
        .map((f) => `- ${f.message}`)
        .join("\n")}`
    )

    const mappedIds = new Set(Object.values(contract.fields).map(([id]) => id))
    const schemaRecord = rawSchema as {
      object: "data_source"
      properties: Record<string, Record<string, unknown>>
    }
    const sanitizedProperties = Object.fromEntries(
      Object.entries(schemaRecord.properties).filter(([, prop]) =>
        mappedIds.has(String(prop.id))
      )
    )

    const query = new URLSearchParams()
    for (const [id] of Object.values(contract.fields)) {
      query.append("filter_properties", decodeURIComponent(id))
    }

    const pages: unknown[] = []
    let cursor: string | undefined
    const seenCursors = new Set<string>()

    do {
      const pagePayload = (await fetchJson(
        `https://api.notion.com/v1/data_sources/${contract.sourceId}/query?${query}`,
        options.token,
        fetchImpl,
        {
          page_size: 100,
          archive_status: "active",
          ...(cursor ? { start_cursor: cursor } : {}),
        }
      )) as {
        results: unknown[]
        has_more: boolean
        next_cursor: string | null
      }
      pages.push(pagePayload)

      if (pagePayload.has_more) {
        assert(
          pagePayload.next_cursor && !seenCursors.has(pagePayload.next_cursor),
          `Invalid or repeated cursor while snapshotting ${contract.label}.`
        )
        seenCursors.add(pagePayload.next_cursor)
        cursor = pagePayload.next_cursor
      } else {
        cursor = undefined
      }
    } while (cursor)

    sources[key] = {
      sourceId: contract.sourceId,
      schema: {
        object: "data_source",
        properties: sanitizedProperties,
      },
      pages,
    }
  }

  return {
    version: 1,
    capturedAt,
    apiVersion: NOTION_API_VERSION,
    sources,
  }
}

/**
 * Returns a deterministic fetch implementation backed by a captured NotionSnapshot
 * so checkNotionSchemas() and syncNotion() replay the exact Notion payloads offline.
 */
export function createSnapshotFetch(snapshot: NotionSnapshot): typeof fetch {
  const bySourceId = new Map<string, NotionSourceSnapshot>(
    Object.values(snapshot.sources).map((source) => [source.sourceId, source])
  )
  const pageIndexes = new Map<string, number>()

  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString())
    const schemaMatch = url.pathname.match(/^\/v1\/data_sources\/([^/]+)$/)
    if (schemaMatch && (!init?.method || init.method === "GET")) {
      const source = bySourceId.get(schemaMatch[1])
      if (!source) return new Response("Not Found", { status: 404 })
      return Response.json(source.schema)
    }

    const queryMatch = url.pathname.match(
      /^\/v1\/data_sources\/([^/]+)\/query$/
    )
    if (queryMatch && init?.method === "POST") {
      const sourceId = queryMatch[1]
      const source = bySourceId.get(sourceId)
      if (!source) return new Response("Not Found", { status: 404 })
      const index = pageIndexes.get(sourceId) ?? 0
      const page = source.pages[index]
      assert(page, `Snapshot exhausted for data source ${sourceId}.`)
      pageIndexes.set(sourceId, index + 1)
      return Response.json(page)
    }

    return new Response(`Unexpected snapshot request: ${url.pathname}`, {
      status: 404,
    })
  }
}
