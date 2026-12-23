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

| Variable                | Required For                                                                                          | Notes                                                                                                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Web app, `db:check`, `notion:sync`                                                                    | Local: `postgresql://lesslonely:lesslonely@127.0.0.1:54329/lesslonely`. Neon: pooled connection URL.                                                                                                  |
| `DIRECT_URL`            | Prisma migrations on Neon                                                                             | Leave unset locally (so migrations use `DATABASE_URL`). Set to Neon direct connection URL in Vercel environments.                                                                                     |
| `NOTION_TOKEN`          | `notion:schema`, `notion:schema:check`, `notion:sync`, `/api/sync`, `/webhooks/notion/<setup-secret>` | Notion internal integration token with **Read content** access to Events, Event Series, and Hosts. Invitations also require **Read content** and **Update content** on Get Involved Form Submissions. |
| `NEON_API_KEY`          | `neonctl` (optional)                                                                                  | Optional if using `neonctl auth` interactively; needed for non-interactive Neon dev branch automation.                                                                                                |
| `NEON_PROJECT_ID`       | `neonctl` (optional)                                                                                  | Optional; pins the Neon project for `neonctl` (or run `neonctl set-context --project-id <id>` once).                                                                                                  |
| `TALLY_API_KEY`         | `/webhooks/notion/<setup-secret>`                                                                     | Reads completed submissions from form `o9bVDx` for volunteer imports. The Notion connection needs read and insert access to Volunteers.                                                               |
| `NOTION_WEBHOOK_SECRET` | `/webhooks/notion/<setup-secret>`                                                                     | Notion subscription verification token for signed events.                                                                                                                                             |
| `RESEND_API_KEY`        | `/webhooks/notion/<setup-secret>`                                                                     | Optional locally; sending-enabled Resend API key for template `get-involved-invitation-1`.                                                                                                            |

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

### Inspect a Notion schema

Set `NOTION_TOKEN` in `.env.local`. Choose one source from the contract or pass a Notion ID directly.

```sh
bun run notion:schema events
bun run notion:schema series
bun run notion:schema hosts
bun run notion:schema get_involved_form_submissions
bun run notion:schema --data-source-id <id>
bun run notion:schema --database-id <id>
```

For a database with multiple sources, select a listed ID and rerun with `--data-source-id`. The `get-involved-invitations` email workflow reads and updates rows in `get_involved_form_submissions`. That source stays outside calendar sync.

### Run One-Way Sync into Local PostgreSQL

```sh
bun run notion:sync
```

`notion:sync` reads all three sources, validates every mapped property ID and type, upserts records atomically into `DATABASE_URL`, and sets `hasNotionPage = false` on rows absent from Notion (including local test fixtures).

## Get Involved invitations

Tally creates the row in Get Involved Form Submissions. Notion sends signed `page.created` and `page.properties_updated` events to `POST /webhooks/notion/<setup-secret>`. The handler uses the existing `NOTION_TOKEN` to read the current page and update it after Resend accepts the email. Submissions stay out of PostgreSQL. Calendar sync and schema checks still cover only the three calendar sources.

On creation or property edits, a row of any age qualifies with Status set to Not contacted, an empty Invitation Email Sent At, a Respondent Name, and a Tally URL pointing to a submission preview for form `o9bVDx`. The URL pattern is a filter, so restrict edits to trusted operators. Never log preview URLs or webhook secrets.

Volunteers of any source qualify with Name, Status `Not contacted` and empty Invitation Email Sent At (`axZh`). Ignore Last contacted. Both flows check email after these gates. Missing or invalid email sets `Couldn't contact` with a specific page comment, without a send or timestamp. Accepted sends stamp Invitation Email Sent At and set `Invitation sent` or `Invited to WhatsApp group`. Delivery failures retain the timestamp.

The private hourly invitation schedule queries both sources for all ages at minute 15 UTC. Notion filters status, empty sent date, nonempty title and the Get Involved submission path. Each query requests only the decision fields and follows pagination. Each candidate is re-read before processing. Each source has a 40-second processing budget per run. Remaining eligible rows carry over. Only webhook events run supporter imports.

For a read-only preview with live Notion access, run `node --env-file=.env.local apps/web/lib/invitation-preview.ts` from the repository root. It prints counts only. Skips count only candidates returned by the filters. No email, updates or comments are sent.

On the same events, a Vibe passed row whose Type of Involvement includes “Step up as a supporter of new or existing gatherings” qualifies for volunteer import. The handler checks Volunteers for a Get Involved Form Submission relation to this page. If absent, it extracts the submission ID from Tally URL (independent of Tally ID and Submitted At), reads the completed submission with `TALLY_API_KEY`, and checks Volunteers for a match on either trimmed, case-insensitive email or phone (ignoring punctuation and treating a ten-digit local number as +1). A single match gets the submission link and Tally Form source while retaining existing links, sources, status and other fields. If multiple volunteers match, the handler logs the submission page ID and returns 502 without writing. Review the contacts and link the correct volunteer manually before retrying. With no match it creates a linked volunteer with name, email, phone, availability, comments in Good to know, Source “Tally Form” and Status “Not contacted”. Existing linked rows are left alone. Two simultaneous deliveries on separate instances can still race. Keep option labels aligned with `packages/notion/src/contract.ts`.

Run `node --test apps/web/lib/get-involved-invitations.test.ts apps/web/lib/notion-subscription.test.ts` for mocked delivery and retry checks. See [production cutover](deployment.md#get-involved-invitation-cutover) for setup.
