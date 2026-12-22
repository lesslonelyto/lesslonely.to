# Architecture Overview

## System & Monorepo Boundaries

```mermaid
flowchart TB
  Notion["Notion Databases<br/>Events · Event Series · Hosts<br/>(Single Source of Truth)"]

  subgraph Monorepo["Bun Workspaces Monorepo"]
    subgraph NotionPkg["packages/notion (@lesslonely/notion)"]
      Contract["contract.ts<br/>Source & Property IDs<br/>Approved Category Colors"]
      Check["schema-check.ts<br/>Drift Validator"]
      Snapshot["snapshot.ts<br/>Sanitized Capture & Replay"]
      Bootstrap["cli/bootstrap.ts<br/>Validate -> Migrate -> Sync"]
      Sync["sync.ts<br/>Transactional Importer"]
    end

    subgraph DbPkg["packages/db (@lesslonely/db)"]
      Prisma["Prisma 7 Schema<br/>& Migrations"]
      DbClient["database() Singleton<br/>& Generated Types"]
    end

    subgraph WebApp["apps/web (@lesslonely/web)"]
      Pages["Next.js 16.5 App Router<br/>Calendar · Hosts · robots.ts"]
      ApiSync["POST /api/sync<br/>Hourly Vercel Schedule"]
      DesignGate["design-guardrails.test.ts<br/>LL-DS-01..LL-DS-11"]
    end
  end

  PG[("PostgreSQL 18.7<br/>Local Podman · CI Ephemeral · Neon")]

  Notion -->|"Read-only GET (6h CI + local)"| Check
  Notion -->|"Hourly Vercel / notion:bootstrap"| Sync
  Notion -->|"Mapped fields only"| Snapshot
  Contract -.->|"validates"| Check
  Contract -.->|"maps fields"| Sync
  Contract -.->|"category color parity"| DesignGate
  Bootstrap --> Check
  Bootstrap --> Prisma
  Bootstrap --> Sync
  Snapshot -.->|"offline replay"| Sync
  Sync --> DbClient
  ApiSync --> Sync
  Pages -->|"Reads only from Postgres"| DbClient
  DbClient <--> PG
  Prisma -->|"migrate deploy"| PG
```

### Quick Layer Map (Terminal-Friendly)

```text
  Notion (Events, Event Series, Hosts)
           │
           ▼
   packages/notion  (@lesslonely/notion)  — contract, schema-check, snapshot, sync, bootstrap
           │
           ▼
     packages/db    (@lesslonely/db)      — Prisma 7 schema, migrations, generated client, DB singleton
           │
           ▼
      apps/web      (@lesslonely/web)     — Next.js 16.5 calendar, hosts, /api/sync, design guardrails
```

## Main Components

- **`apps/web` (`@lesslonely/web`)** — Public Next.js 16.5 website (`lesslonely.to`). Reads events, categories, and hosts from PostgreSQL via `@lesslonely/db`, triggers hourly Notion sync via the private Vercel scheduled route `apps/web/app/api/sync/route.ts`, blocks crawler indexing off-production via `apps/web/app/robots.ts`, and enforces visual design consistency via `apps/web/lib/design-guardrails.test.ts`.
- **`packages/db` (`@lesslonely/db`)** — Owns the PostgreSQL data model (`Event`, `EventCategory`, `EventSeries`, `Host`), Prisma 7 migrations, generated client (`packages/db/generated/prisma`, gitignored), and the shared `database()` connection singleton.
- **`packages/notion` (`@lesslonely/notion`)** — Owns the Notion API version (`2026-12-01`), declarative schema contract (`NOTION_SOURCES`, `NOTION_CATEGORY_COLORS`), schema drift engine (`validateDataSourceSchema`, `checkNotionSchemas`), sanitized snapshot capture/replay (`snapshot.ts`), deterministic bootstrap (`cli/bootstrap.ts`), and transactional importer (`syncNotion`).
- **`tooling/`** — Local developer infrastructure scripts (`tooling/postgres.sh`, `tooling/doctor.mjs`) that are not runtime app code.
- **`docs/`** — Engineering harness: architecture, ADRs, design philosophy/constraints, quality gates, runbooks, learning guides, specs, and plans.

## Boundaries (Mechanically Enforced via ESLint)

- `packages/db` must not depend on `packages/notion`, `apps/web`, Next.js, or React.
- `packages/notion` may depend on `@lesslonely/db` but must not depend on `apps/web`, Next.js, or React.
- `apps/web` must import database types/clients from `@lesslonely/db` and Notion sync/contracts from `@lesslonely/notion` — never via relative paths into `packages/db/` or `packages/notion/`.
- Public page renders read **only** from PostgreSQL (`DATABASE_URL`), never directly from Notion, keeping the site fast and resilient during Notion outages. See [ADR 0001](../adr/0001-notion-postgres-boundary.md).

## Main Flows

### 1. Transactional Notion-to-PostgreSQL Sync

```mermaid
sequenceDiagram
  autonumber
  participant Trigger as Vercel Schedule / CLI
  participant Sync as @lesslonely/notion syncNotion()
  participant PG as PostgreSQL 18.7
  participant Notion as Notion API (2026-12-01)

  Trigger->>Sync: POST /api/sync or bun run notion:bootstrap
  Sync->>PG: BEGIN + pg_try_advisory_xact_lock(423001)
  alt Lock already held by another sync
    PG-->>Sync: acquired = false
    Sync-->>Trigger: { alreadyRunning: true } (clean exit)
  else Lock acquired
    Sync->>Notion: GET + paginated POST /query (Hosts, Event Series, Events)
    Notion-->>Sync: Schema + active pages
    Note over Sync: Validate every property ID, type, cursor & relation via Superstruct.<br/>Any error aborts before DB writes, preserving last good snapshot.
    Sync->>PG: Upsert Hosts -> EventSeries -> EventCategories -> Events
    Sync->>PG: Set hasNotionPage = false on missing rows & prune removed categories
    Sync->>PG: COMMIT
    Sync-->>Trigger: { events, series, hosts }
  end
```

### 2. Environments, CI & Schema Drift Detection

```mermaid
flowchart LR
  Dev["Contributor / Agent<br/>feature/* branch<br/>bun run doctor & check:all"]
  PR["Pull Request -> staging<br/>GitHub Actions CI (Free)<br/>+ Vercel Preview (Isolated DB)"]
  Stage["staging branch<br/>Vercel Staging Environment<br/>(Staging Neon DB · robots noindex)"]
  Prod["main branch<br/>Vercel Production<br/>(Prod Neon DB · lesslonely.to)"]
  Drift["Every 6h GitHub Action<br/>Ephemeral Postgres 18.7<br/>bun run notion:bootstrap"]
  Issue["Auto-managed GitHub Issue<br/>(label: notion-schema-drift)"]

  Dev -->|"Husky pre-commit"| PR
  PR -->|"CI green + Review"| Stage
  Stage -->|"Soak + Promotion PR"| Prod
  Drift -->|"On schema drift / sync error"| Issue
```

### 3. Event Calendar & Map Discovery Rendering

1. `apps/web/app/page.tsx` (`force-dynamic`) queries PostgreSQL for active events (`hasNotionPage = true`), supporting URL-synced filters for view (`list` | `map`), category (`category`), date range (`all` | `today` | `week`), and price (`free`).
2. List view renders upcoming dated events in a timeline plus undated events; Map view (`?view=map`) lazy-loads `apps/web/app/event-map-view.tsx` via `next/dynamic` (`ssr: false`, 0 KB added to List view), grouping events with numeric `Event.place` coordinates into numbered venue pins with opt-in `Near me` geolocation and one-tap Directions links.
3. Event timestamps and human-relatable relative labels (`Happening now`, `Starts in 45 min`, `Tomorrow`, `In 3 days`) are computed strictly in `America/Toronto` via `apps/web/lib/toronto.ts`; category badges bind `data-event-category-color` to the CSS tokens in `apps/web/app/globals.css`.

### Calendar Feeds

Calendar apps can follow `/calendar.ics` (every event), `/hosts/<id>/calendar.ics`, and `/series/<id>/calendar.ics`. `/events/<id>/calendar.ics` is a one-time copy of a single event. `apps/web/lib/calendar-feed.ts` applies the homepage's publication rule (still in Notion, linked, and dated), so hiding an event on the site also removes it from followed calendars. Past events stay for 30 days. Responses are cached at the edge for 15 minutes because calendar apps poll all day.

Keep these addresses stable: people's calendar apps keep requesting them long after they follow. They must also stay out of `/api/`, which `robots.ts` disallows, because Google Calendar respects `robots.txt`.

## Useful Code References

- `packages/notion/src/contract.ts` — Mapped Notion source IDs, property IDs/types, and approved category colors.
- `packages/notion/src/schema-check.ts` — Schema diff engine and Markdown/text report formatters.
- `packages/notion/src/snapshot.ts` — Sanitized (mapped-fields-only) Notion snapshot capture and offline replay.
- `packages/notion/src/sync.ts` — Transactional Notion importer and Toronto DST date-bound conversion.
- `packages/db/prisma/schema.prisma` — PostgreSQL schema and indexes.
- `apps/web/app/api/sync/route.ts` — Private Vercel scheduled sync handler.
- `apps/web/app/robots.ts` — Prevents search indexing outside `VERCEL_ENV=production`.
- `apps/web/app/globals.css` — Canonical light/dark OKLCH theme tokens and Notion category color styles.
- `apps/web/lib/design-guardrails.test.ts` — Automated UI & token guardrail tests.
