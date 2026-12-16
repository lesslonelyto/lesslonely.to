import { Prisma, type PrismaClient } from "../generated/prisma/client.ts"

export type SearchMatch = {
  notionId: string
  rank: number
}

const MAX_QUERY_LENGTH = 100

/** Trims, strips null bytes, collapses whitespace, and caps length for search queries. */
export function normalizeSearchQuery(raw: string | null | undefined): string {
  if (!raw) return ""
  return raw
    .replaceAll("\0", "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, MAX_QUERY_LENGTH)
}

/**
 * Builds a safe PostgreSQL prefix `to_tsquery` string (e.g. "read book" -> "read:* & book:*")
 * so partial words match instantaneously while typing.
 */
export function buildPrefixTsQuery(query: string): string | null {
  const normalized = normalizeSearchQuery(query)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
  const tokens = normalized
    .split(/[^a-z0-9]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
    .slice(0, 8)

  if (tokens.length === 0) return null
  return tokens.map((token) => `${token}:*`).join(" & ")
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * Runs weighted PostgreSQL full-text (`tsvector`) + trigram (`pg_trgm`) fuzzy search
 * across active upcoming events, their venues, series, hosts, and categories.
 */
export async function searchEventIds(
  db: PrismaClient,
  rawQuery: string,
  startsAtGte: Date
): Promise<SearchMatch[]> {
  const query = normalizeSearchQuery(rawQuery)
  if (!query) return []

  const prefixTs = buildPrefixTsQuery(query)
  const likePattern = `%${escapeLikePattern(query)}%`
  // Apply fuzzy trigram matching for 4+ character queries so short 1-3 char inputs stay exact.
  const useFuzzy = query.length >= 4
  const nameThreshold = query.length <= 4 ? 0.5 : 0.42
  const placeThreshold = query.length <= 4 ? 0.55 : 0.48
  const relatedThreshold = query.length <= 4 ? 0.52 : 0.45

  const rows = await db.$queryRaw<Array<{ notionId: string; rank: number }>>(
    Prisma.sql`
      WITH params AS (
        SELECT
          public.ll_normalize_search(${query}) AS q,
          public.ll_normalize_search(${likePattern}) AS q_like,
          websearch_to_tsquery('english', public.ll_normalize_search(${query})) AS web_tsq,
          CASE
            WHEN ${prefixTs}::text IS NOT NULL
              THEN to_tsquery('english', ${prefixTs})
            ELSE NULL
          END AS prefix_tsq
      ),
      candidates AS (
        SELECT
          e."notionId",
          e."startsAt",
          e.name,
          public.ll_normalize_search(e.name) AS norm_name,
          public.ll_normalize_search(
            coalesce(e.place->>'name', '') || ' ' || coalesce(e.place->>'address', '')
          ) AS norm_place,
          public.ll_normalize_search(e.description) AS norm_desc,
          public.ll_normalize_search(coalesce(s.name, '')) AS norm_series,
          public.ll_normalize_search(
            coalesce(
              (
                SELECT string_agg(h.name, ' ')
                FROM "_EventToHost" eh
                JOIN "Host" h ON h."notionId" = eh."B"
                WHERE eh."A" = e."notionId" AND h."hasNotionPage" = true
              ),
              ''
            )
          ) AS norm_hosts,
          public.ll_normalize_search(
            coalesce(
              (
                SELECT string_agg(ec.name, ' ')
                FROM "_EventToEventCategory" ece
                JOIN "EventCategory" ec ON ec."notionId" = ece."B"
                WHERE ece."A" = e."notionId"
              ),
              ''
            )
          ) AS norm_categories,
          (
            setweight(to_tsvector('english', public.ll_normalize_search(e.name)), 'A') ||
            setweight(
              to_tsvector(
                'english',
                public.ll_normalize_search(
                  coalesce(e.place->>'name', '') || ' ' || coalesce(e.place->>'address', '')
                )
              ),
              'B'
            ) ||
            setweight(to_tsvector('english', public.ll_normalize_search(e.description)), 'C')
          ) AS event_tsv
        FROM "Event" e
        LEFT JOIN "EventSeries" s ON s."notionId" = e."seriesId"
        WHERE e."hasNotionPage" = true
          AND e.url IS NOT NULL
          AND e."startsAt" >= ${startsAtGte}
      ),
      scored AS (
        SELECT
          c."notionId",
          c."startsAt",
          c.name,
          (
            CASE WHEN c.norm_name LIKE p.q_like ESCAPE '\' THEN 4.0 ELSE 0.0 END +
            CASE WHEN c.norm_place LIKE p.q_like ESCAPE '\' THEN 2.4 ELSE 0.0 END +
            CASE WHEN c.norm_series LIKE p.q_like ESCAPE '\' THEN 2.2 ELSE 0.0 END +
            CASE WHEN c.norm_hosts LIKE p.q_like ESCAPE '\' THEN 2.2 ELSE 0.0 END +
            CASE WHEN c.norm_categories LIKE p.q_like ESCAPE '\' THEN 2.0 ELSE 0.0 END +
            CASE WHEN c.norm_desc LIKE p.q_like ESCAPE '\' THEN 0.9 ELSE 0.0 END +
            ts_rank_cd(c.event_tsv, p.web_tsq) * 3.0 +
            CASE
              WHEN p.prefix_tsq IS NOT NULL THEN
                ts_rank_cd(
                  c.event_tsv ||
                  setweight(to_tsvector('english', c.norm_series || ' ' || c.norm_hosts || ' ' || c.norm_categories), 'B'),
                  p.prefix_tsq
                ) * 2.0
              ELSE 0.0
            END +
            CASE
              WHEN ${useFuzzy} THEN
                word_similarity(p.q, c.norm_name) * 3.5 +
                word_similarity(p.q, c.norm_place) * 2.2 +
                word_similarity(p.q, c.norm_series) * 2.0 +
                word_similarity(p.q, c.norm_hosts) * 2.0 +
                word_similarity(p.q, c.norm_categories) * 1.8 +
                word_similarity(p.q, c.norm_desc) * 0.7
              ELSE 0.0
            END
          )::double precision AS rank,
          (
            c.norm_name LIKE p.q_like ESCAPE '\' OR
            c.norm_place LIKE p.q_like ESCAPE '\' OR
            c.norm_series LIKE p.q_like ESCAPE '\' OR
            c.norm_hosts LIKE p.q_like ESCAPE '\' OR
            c.norm_categories LIKE p.q_like ESCAPE '\' OR
            c.norm_desc LIKE p.q_like ESCAPE '\' OR
            c.event_tsv @@ p.web_tsq OR
            (
              p.prefix_tsq IS NOT NULL AND (
                c.event_tsv ||
                to_tsvector('english', c.norm_series || ' ' || c.norm_hosts || ' ' || c.norm_categories)
              ) @@ p.prefix_tsq
            ) OR
            (
              ${useFuzzy} AND (
                word_similarity(p.q, c.norm_name) >= ${nameThreshold} OR
                word_similarity(p.q, c.norm_place) >= ${placeThreshold} OR
                word_similarity(p.q, c.norm_series) >= ${relatedThreshold} OR
                word_similarity(p.q, c.norm_hosts) >= ${relatedThreshold} OR
                word_similarity(p.q, c.norm_categories) >= ${relatedThreshold} OR
                word_similarity(p.q, c.norm_desc) >= 0.58
              )
            )
          ) AS matched
        FROM candidates c
        CROSS JOIN params p
      )
      SELECT "notionId"::text AS "notionId", rank
      FROM scored
      WHERE matched = true
      ORDER BY rank DESC, "startsAt" ASC NULLS LAST, name ASC
    `
  )

  return rows
}

/**
 * Runs weighted PostgreSQL full-text (`tsvector`) + trigram (`pg_trgm`) fuzzy search
 * across active hosts (name, type, description).
 */
export async function searchHostIds(
  db: PrismaClient,
  rawQuery: string
): Promise<SearchMatch[]> {
  const query = normalizeSearchQuery(rawQuery)
  if (!query) return []

  const prefixTs = buildPrefixTsQuery(query)
  const likePattern = `%${escapeLikePattern(query)}%`
  const useFuzzy = query.length >= 4
  const nameThreshold = query.length <= 4 ? 0.5 : 0.42
  const typeThreshold = query.length <= 4 ? 0.52 : 0.45

  const rows = await db.$queryRaw<Array<{ notionId: string; rank: number }>>(
    Prisma.sql`
      WITH params AS (
        SELECT
          public.ll_normalize_search(${query}) AS q,
          public.ll_normalize_search(${likePattern}) AS q_like,
          websearch_to_tsquery('english', public.ll_normalize_search(${query})) AS web_tsq,
          CASE
            WHEN ${prefixTs}::text IS NOT NULL
              THEN to_tsquery('english', ${prefixTs})
            ELSE NULL
          END AS prefix_tsq
      ),
      candidates AS (
        SELECT
          h."notionId",
          h.name,
          public.ll_normalize_search(h.name) AS norm_name,
          public.ll_normalize_search(coalesce(h.type, '')) AS norm_type,
          public.ll_normalize_search(h.description) AS norm_desc,
          (
            setweight(to_tsvector('english', public.ll_normalize_search(h.name)), 'A') ||
            setweight(to_tsvector('english', public.ll_normalize_search(coalesce(h.type, ''))), 'B') ||
            setweight(to_tsvector('english', public.ll_normalize_search(h.description)), 'C')
          ) AS host_tsv
        FROM "Host" h
        WHERE h."hasNotionPage" = true
      ),
      scored AS (
        SELECT
          c."notionId",
          c.name,
          (
            CASE WHEN c.norm_name LIKE p.q_like ESCAPE '\' THEN 4.0 ELSE 0.0 END +
            CASE WHEN c.norm_type LIKE p.q_like ESCAPE '\' THEN 1.8 ELSE 0.0 END +
            CASE WHEN c.norm_desc LIKE p.q_like ESCAPE '\' THEN 1.0 ELSE 0.0 END +
            ts_rank_cd(c.host_tsv, p.web_tsq) * 3.0 +
            CASE
              WHEN p.prefix_tsq IS NOT NULL THEN ts_rank_cd(c.host_tsv, p.prefix_tsq) * 2.0
              ELSE 0.0
            END +
            CASE
              WHEN ${useFuzzy} THEN
                word_similarity(p.q, c.norm_name) * 3.5 +
                word_similarity(p.q, c.norm_type) * 1.8 +
                word_similarity(p.q, c.norm_desc) * 0.8
              ELSE 0.0
            END
          )::double precision AS rank,
          (
            c.norm_name LIKE p.q_like ESCAPE '\' OR
            c.norm_type LIKE p.q_like ESCAPE '\' OR
            c.norm_desc LIKE p.q_like ESCAPE '\' OR
            c.host_tsv @@ p.web_tsq OR
            (p.prefix_tsq IS NOT NULL AND c.host_tsv @@ p.prefix_tsq) OR
            (
              ${useFuzzy} AND (
                word_similarity(p.q, c.norm_name) >= ${nameThreshold} OR
                word_similarity(p.q, c.norm_type) >= ${typeThreshold} OR
                word_similarity(p.q, c.norm_desc) >= 0.58
              )
            )
          ) AS matched
        FROM candidates c
        CROSS JOIN params p
      )
      SELECT "notionId"::text AS "notionId", rank
      FROM scored
      WHERE matched = true
      ORDER BY rank DESC, name ASC
    `
  )

  return rows
}
