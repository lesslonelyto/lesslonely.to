# Local Development Runbook

## Prerequisites

- **Bun** `1.4.5` (manages workspaces, installs, and scripts)
- **Node.js** `22.18+` (pinned to `22.23.5` in `mise.toml`; runs Next.js, scripts, and native TS tests)
- **Container runtime or local PostgreSQL** (optional — only needed to run the calendar locally; `bun run check:all` and `bun run build` work without a DB). `tooling/postgres.sh` auto-detects **Podman** or **Docker** (**OrbStack** is a lightweight macOS drop-in for `docker`), or you can point `DATABASE_URL` at native Homebrew PostgreSQL / a Neon dev branch.
- **mise** (optional; `mise install` installs pinned Bun, Node, `neonctl`, and `vercel`)

Install dependencies from the repo root:

```sh
bun install
```

## Environment Variables

Copy `.env.example` to `.env.local` **at the repository root**:

```sh
cp .env.example .env.local
```

Both `apps/web/next.config.mjs`, `packages/db/prisma.config.ts`, and root CLI scripts (`db:check`, `notion:*`) automatically read the root `.env.local`.

| Variable                | Required For                                                       | Notes                                                                                                             |
| ----------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Web app, `db:check`, `notion:sync`                                 | Local: `postgresql://lesslonely:lesslonely@127.0.0.1:54329/lesslonely`. Neon: pooled connection URL.              |
| `DIRECT_URL`            | Prisma migrations on Neon                                          | Leave unset locally (so migrations use `DATABASE_URL`). Set to Neon direct connection URL in Vercel environments. |
| `NOTION_TOKEN`          | `notion:schema`, `notion:schema:check`, `notion:sync`, `/api/sync` | Notion internal integration token with **Read content** access to Events, Event Series, and Hosts.                |
| `NOTION_DATABASE_ID`    | `notion:schema`                                                    | Optional; used only for single-database schema inspection.                                                        |
| `NOTION_DATA_SOURCE_ID` | `notion:schema`                                                    | Optional; disambiguates multi-source Notion databases during inspection.                                          |

## Local PostgreSQL (18.7)

Both the local container and Neon use PostgreSQL 18.7.

1. Ensure your container runtime is running (**OrbStack** / Docker Desktop on macOS, or `podman machine start` for Podman).
2. Create or start the local container (`127.0.0.1:54329`, volume `lesslonely-postgres`):
   ```sh
   bun run db:up      # or: mise run postgres / sh tooling/postgres.sh
   ```
   (`tooling/postgres.sh` auto-detects `podman` or `docker` — including OrbStack's `docker` CLI; override with `CONTAINER_ENGINE=docker` if both are installed.)
3. Verify the container and database connection:
   ```sh
   bun run db:check
   ```
   _(Prefer no containers? You can also run native PostgreSQL, e.g. `brew services start postgresql@18 && createdb lesslonely`, or a personal Neon dev branch via `neonctl` and point `DATABASE_URL` in `.env.local` there.)_
   `db:check` prints the PostgreSQL server version on success.
4. Apply pending Prisma migrations on a fresh database or after pulling new migrations:
   ```sh
   bun run db:migrate:status
   bun run db:migrate:deploy
   bun run db:migrate:status
   ```

> **Local safety:** Confirm `.env.local` points `DATABASE_URL` to `127.0.0.1:54329` and leave `DIRECT_URL` unset in both `.env.local` and your shell. Prisma migrations prefer `DIRECT_URL` when set.

## Deterministic Local Bootstrap (Same Command as CI)

Notion is the single source of truth — we avoid maintaining duplicate fake schemas or hand-crafted seed data. Run one deterministic command to validate the Notion schema, apply pending Prisma migrations, and sync local PostgreSQL:

```sh
bun run notion:bootstrap
```

- **With `NOTION_TOKEN` in `.env.local`:** Validates all 3 live Notion data sources against `packages/notion/src/contract.ts`, runs `prisma migrate deploy`, and syncs live Notion records atomically into local PostgreSQL. Aborts before any DB writes if Notion schema drift is detected.
- **Offline / snapshot replay (`--from-snapshot`):** A maintainer with `NOTION_TOKEN` can run `bun run notion:snapshot` to save a sanitized (mapped-fields-only, zero private columns) Notion response snapshot to `packages/notion/fixtures/snapshot.json`. Contributors without a token can replay that exact snapshot through the real `syncNotion()` pipeline with `bun run notion:bootstrap -- --from-snapshot`.
- **Safety lock:** `notion:bootstrap` refuses any `DATABASE_URL` whose host is not `localhost` or `127.0.0.1` unless `--allow-remote` is explicitly passed.

## Running the Web App

```sh
bun run dev       # Starts @lesslonely/web at http://localhost:3000
mise run dev      # Starts local PostgreSQL + @lesslonely/web in parallel
```

To add or update shadcn/ui primitives inside `apps/web`:

```sh
bun run shadcn -- --version
bun run shadcn -- add <component>
```

## Prisma Schema & Migrations

Model summary (see `packages/db/prisma/schema.prisma`):

| Notion Database | Prisma Model & Fields                                                                                                                                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Events          | `Event` — name, description, type, URL, categories (`EventCategory[]`), external cover image URLs, place JSON, decimal CAD price bounds (`priceMin`/`priceMax`), `startsAt`/`endsAt` timestamps (date-only events span 12:00 a.m. first day to 11:59 p.m. last day in `America/Toronto`), optional single `EventSeries`, and `Host[]`. |
| Event Series    | `EventSeries` — name, relations to `Event[]` and `Host[]`.                                                                                                                                                                                                                                                                             |
| Hosts           | `Host` — name, type, description, Instagram/Luma/website URLs, external display picture URLs, relations to `Event[]` and `EventSeries[]`.                                                                                                                                                                                              |

- Page-backed models use the Notion page UUID as `@id`, store `editedAt`, and track `hasNotionPage`.
- Notion-hosted file URLs expire, so only external URLs are persisted.
- For free or unknown-price events in Notion, leave `Price (min)` and `Price (max)` blank; enter known CAD ticket prices for paid events.
- When changing `packages/db/prisma/schema.prisma`, always generate a migration with:
  ```sh
  bun run db:migrate:dev -- --name describe_change
  ```

## Notion Schema Validation & Sync

Create an internal Notion integration with **Read content** access and share all three databases (Events, Event Series, Hosts) from each database's **Connections** menu ([Notion developer portal](https://www.notion.so/my-integrations)).

### Validate Live Notion Schema Against Contract

```sh
bun run notion:schema:check            # Human-readable drift report (exits 1 on breaking drift)
bun run notion:schema:check -- --strict # Also fail on warnings (e.g., unknown category colors)
bun run notion:schema:check -- --json   # Machine-readable JSON report
```

### Inspect an Arbitrary Notion Database or Data Source

Set `NOTION_DATABASE_ID` (and `NOTION_DATA_SOURCE_ID` if needed) in `.env.local`, then run:

```sh
bun run notion:schema
```

### Run One-Way Sync into Local PostgreSQL

```sh
bun run notion:sync
```

`notion:sync` reads all three sources, validates every mapped property ID and type, upserts records atomically into `DATABASE_URL`, and sets `hasNotionPage = false` on rows absent from Notion (including local test fixtures).
