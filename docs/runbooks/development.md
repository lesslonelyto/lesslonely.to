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
| `NEON_API_KEY`          | `neonctl` (optional)                                               | Optional if using `neonctl auth` interactively; needed for non-interactive Neon dev branch automation.            |
| `NEON_PROJECT_ID`       | `neonctl` (optional)                                               | Optional; pins the Neon project for `neonctl` (or run `neonctl set-context --project-id <id>` once).              |
| `TALLY_WEBHOOK_SECRET`  | `/webhooks/get-involved-form-submission`                           | Optional locally; Tally HMAC signing secret for Get Involved follow-up emails.                                    |
| `RESEND_API_KEY`        | `/webhooks/get-involved-form-submission`                           | Optional locally; sending-enabled Resend API key for template `get-involved-follow-up`.                           |

## Database Setup (Choose One)

Both Neon and local containers use PostgreSQL 18.7. (`bun run check:all` and `bun run build` run completely offline and do not need any database.)

### Option A: Personal Neon Dev Branch (Recommended for Maintainers — Zero Containers)

If you have access to the project's Neon organization, a personal copy-on-write dev branch gives you exact Postgres 18.7 parity with **zero local Docker/Podman overhead**:

1. Authenticate `neonctl` once and point your default context at the **`lesslonely-nonprod`** Neon project (never `lesslonely-prod`), either via interactive OAuth (`mise exec -- neonctl auth`) or by exporting `NEON_API_KEY` + `NEON_PROJECT_ID` in your dotfiles:
   ```sh
   mise exec -- neonctl auth
   mise exec -- neonctl set-context --project-id <nonprod-project-id>
   ```
2. Check active branches first (Neon Free Tier caps each project at **10 branches** and **100 CU-hours/month**, auto-suspending after 5 min idle), and delete any merged/stale `dev-*` branches:
   ```sh
   mise exec -- neonctl branches list
   ```
3. Create a task-scoped branch named `dev-<handle>-<feature-slug>` (for example `dev-monty-price-filter`) off `staging`:
   ```sh
   BRANCH="dev-<handle>-<feature-slug>"
   mise exec -- neonctl branches create --name "$BRANCH" --parent staging
   ```
4. Fetch the branch's **pooled** (`DATABASE_URL`) and **direct** (`DIRECT_URL`) URLs into root `.env.local`:
   ```sh
   mise exec -- neonctl connection-string "$BRANCH" --pooled
   mise exec -- neonctl connection-string "$BRANCH"
   ```
5. Verify the connection and migration status:
   ```sh
   bun run db:check
   bun run db:migrate:status
   ```
6. **Cleanup after PR merge:** Delete the disposable dev branch so it does not consume one of the 10 free-tier branch slots:
   ```sh
   mise exec -- neonctl branches delete "$BRANCH"
   ```

> **Safety & Free-Tier Rules:** Never point `.env.local` at `lesslonely-prod` or the `staging` branch — always branch in `lesslonely-nonprod` under `dev-<handle>-<feature-slug>`. Keep dev computes at 0.25 CU with 5-minute scale-to-zero and avoid leaving polling loops pointed at Neon branches. (`bun run notion:bootstrap` refuses non-local hosts by default unless `--allow-remote` is explicitly passed.)

### Option B: Local PostgreSQL 18.7 (For External Contributors / Offline Dev)

1. Ensure your container runtime is running (**OrbStack** or Docker Desktop on macOS, or `podman machine start` for Podman).
2. Confirm `.env.local` points `DATABASE_URL` to `127.0.0.1:54329` and leave `DIRECT_URL` **unset** in both `.env.local` and your shell (Prisma migrations prefer `DIRECT_URL` when set).
3. Create or start the local container (`127.0.0.1:54329`, volume `lesslonely-postgres`):
   ```sh
   bun run db:up      # or: mise run postgres / sh tooling/postgres.sh
   ```
   (`tooling/postgres.sh` auto-detects `podman` or `docker` — including OrbStack's `docker` CLI; override with `CONTAINER_ENGINE=docker` if both are installed.)
4. Verify the connection and apply migrations (or run `bun run notion:bootstrap` below):
   ```sh
   bun run db:check
   bun run db:migrate:status
   bun run db:migrate:deploy
   ```
   _(Prefer no containers at all? Run native PostgreSQL, e.g. `brew services start postgresql@18 && createdb lesslonely`, and point `DATABASE_URL` in `.env.local` to `postgresql://localhost:5432/lesslonely`.)_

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

### Local Dev Gotchas

- **Lockfile compatibility (`bun@1.4.5`):** Always use `bun@1.4.5` (`mise exec -- bun add ...` or `bunx bun@1.4.5 install`) when changing dependencies or `bun.lock`. Older system Bun (`1.3.x`) drops nested `overrides` from `package.json`, causing CI's `bun install --frozen-lockfile` to fail.
- **Restart `bun run dev` after `bun run build`:** Running `bun run build` overwrites `apps/web/.next/` chunks while `next dev` is running, causing blank pages or 404 chunk errors until `bun run dev` is restarted.
- **Use `http://localhost:3000`, not `http://127.0.0.1:3000`:** Next.js 16 dev cross-origin checks return HTTP `403` for `/__nextjs_font/*` and block client hydration on `127.0.0.1`.
- **Local theme isolation:** `ThemeProvider` in `apps/web/app/layout.tsx` uses `storageKey="lesslonely-theme"` so `localhost:3000` does not inherit `localStorage.theme="dark"` from other local apps.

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

## Get Involved Form Follow-Up Webhook

Set `TALLY_WEBHOOK_SECRET` and a sending-enabled `RESEND_API_KEY` in `.env.local` for local testing and in the Vercel Production environment before deploying. Publish the Resend template with alias `get-involved-follow-up`, a sender on a verified domain, and a subject. The Tally form needs one required field labeled `Name` and one required Email block; `apps/web/app/webhooks/get-involved-form-submission/route.ts` sends to that address and passes `Name` as `respondentName`.

In the published Tally form, open **Integrations -> Webhooks -> Connect**, set the endpoint URL to `https://lesslonely.to/webhooks/get-involved-form-submission`, paste `TALLY_WEBHOOK_SECRET` into **Add a signing secret**, and leave custom HTTP headers blank ([Tally webhook setup](https://tally.so/help/webhooks)).

To test before deploying, run `bun run dev` and `ngrok http 3000` in separate terminals, point Tally at `<ngrok-https-url>/webhooks/get-involved-form-submission`, submit with your own email, and verify HTTP `204` in Tally's events log plus the personalized email in your inbox ([ngrok webhook testing](https://ngrok.com/docs/share-localhost/webhooks)). Update Tally back to the production URL after deploying.
