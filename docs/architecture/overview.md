# Architecture Overview

## Monorepo Layout & Ownership

```text
  Notion (Source of Truth: Events, Event Series, Hosts)
           │
           │  Hourly Vercel Schedule (/api/sync) + CLI (bun run notion:sync)
           │  + 6-hour GH Actions Drift Check (bun run notion:schema:check)
           ▼
   packages/notion  (@lesslonely/notion)
     ├── contract.ts      Single source of truth for source IDs, property IDs/types, category colors
     ├── schema-check.ts  Read-only schema validator & drift reporter
     ├── snapshot.ts      Sanitized (mapped-fields-only) Notion snapshot capture & offline replay
     └── sync.ts          Transactional one-way Notion -> PostgreSQL importer
           │
           ▼
     packages/db    (@lesslonely/db)
     ├── prisma/          Schema & versioned PostgreSQL migrations
     └── src/index.ts     Prisma 7 client singleton (PrismaPg adapter) & exported types
           │
           ▼
      apps/web      (@lesslonely/web)
     ├── app/             Next.js 16.5 App Router calendar, hosts directory, /api/sync
     ├── components/      shadcn/ui (base-maia / @base-ui/react) + ReUI timeline
     └── lib/             Web-only formatting, cover image guards, design-guardrails.test.ts
```

## Main Components

- **`apps/web` (`@lesslonely/web`)** — Public Next.js 16.5 website (`lesslonely.to`). Reads events, categories, and hosts from PostgreSQL via `@lesslonely/db`, triggers hourly Notion sync via the private Vercel scheduled route `apps/web/app/api/sync/route.ts`, and enforces visual design consistency via `apps/web/lib/design-guardrails.test.ts`.
- **`packages/db` (`@lesslonely/db`)** — Owns the PostgreSQL data model (`Event`, `EventCategory`, `EventSeries`, `Host`), Prisma 7 migrations, generated client (`packages/db/generated/prisma`, gitignored), and the shared `database()` connection singleton.
- **`packages/notion` (`@lesslonely/notion`)** — Owns the Notion API version (`2026-12-01`), declarative schema contract (`NOTION_SOURCES`, `NOTION_CATEGORY_COLORS`), schema drift engine (`validateDataSourceSchema`, `checkNotionSchemas`), and transactional importer (`syncNotion`).
- **`tooling/`** — Local developer infrastructure scripts (`tooling/postgres.sh`) that are not runtime app code.
- **`docs/`** — Engineering harness: architecture, ADRs, design philosophy/constraints, quality gates, runbooks, learning guides, specs, and plans.

## Boundaries

- `packages/db` must not depend on `packages/notion` or `apps/web`.
- `packages/notion` may depend on `@lesslonely/db` but must not depend on `apps/web` or Next.js/React packages.
- `apps/web` must import database types/clients from `@lesslonely/db` and Notion sync/contracts from `@lesslonely/notion` — never via relative paths into `packages/db/generated/`.
- Public page renders read **only** from PostgreSQL (`DATABASE_URL`), never directly from Notion, keeping the site fast and resilient during Notion outages. See [ADR 0001](../adr/0001-notion-postgres-boundary.md).

## Main Flows

### 1. Scheduled & Manual Notion Sync

1. Vercel Schedules invokes `POST /api/sync` (`apps/web/app/api/sync/route.ts`) hourly (configured in `apps/web/vercel.json`), or an operator runs `bun run notion:sync`.
2. `syncNotion()` acquires PostgreSQL advisory transaction lock `423001` (`pg_try_advisory_xact_lock`) so concurrent syncs exit cleanly.
3. All three Notion data sources (`Hosts`, `Event Series`, `Events`) are fetched, schema-validated via `superstruct`, and paginated to completion **before** any database row is mutated.
4. Hosts, Event Series, Event Categories (by stable Notion option ID + schema color), and Events are upserted inside one transaction; missing pages are marked `hasNotionPage = false` only after a complete read.

### 2. Schema Drift Detection

1. Every 6 hours (and on PRs touching `packages/notion/**` or `packages/db/prisma/**` when `NOTION_TOKEN` is present), GitHub Actions runs `bun run notion:schema:check`.
2. `checkNotionSchemas()` sends read-only `GET /v1/data_sources/:id` requests for all three mapped sources and diffs them against `NOTION_SOURCES`.
3. Missing required property IDs or changed property types are reported as **breaking** drift and automatically open/update a single GitHub Issue labeled `notion-schema-drift` (auto-closing once fixed).

### 3. Event Calendar Rendering

1. `apps/web/app/page.tsx` (`force-dynamic`) queries PostgreSQL for all events with `hasNotionPage = true` and renders upcoming dated events in a timeline plus undated events, filtered optionally by category ID.
2. Event timestamps are displayed strictly in `America/Toronto` via `apps/web/lib/toronto.ts`; category badges bind `data-event-category-color` to the CSS tokens in `apps/web/app/globals.css`.

## Useful Code References

- `packages/notion/src/contract.ts` — Mapped Notion source IDs, property IDs/types, and approved category colors.
- `packages/notion/src/schema-check.ts` — Schema diff engine and Markdown/text report formatters.
- `packages/notion/src/sync.ts` — Transactional Notion importer and Toronto DST date-bound conversion.
- `packages/db/prisma/schema.prisma` — PostgreSQL schema and indexes.
- `apps/web/app/api/sync/route.ts` — Private Vercel scheduled sync handler.
- `apps/web/app/globals.css` — Canonical light/dark OKLCH theme tokens and Notion category color styles.
- `apps/web/lib/design-guardrails.test.ts` — Automated UI & token guardrail tests.
