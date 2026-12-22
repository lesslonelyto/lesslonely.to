# AGENTS.md

## What This Repo Is

Monorepo for **One Less Lonely Winter** (`lesslonely.to`), a Toronto community event calendar and related tooling. Uses Bun workspaces (`bun@1.4.5`) and Node.js (`>=22.18`, pinned to `22.23.5` in `mise.toml`):

- `apps/web` (`@lesslonely/web`) — Next.js 16.5 App Router calendar site, host directory, private Vercel schedule route (`/api/sync`), and Tally/Resend follow-up webhook (`/webhooks/get-involved-form-submission`).
- `packages/db` (`@lesslonely/db`) — Prisma 7 schema, PostgreSQL migrations, generated client, and DB connection singleton.
- `packages/notion` (`@lesslonely/notion`) — Declarative Notion schema contract, live drift validator, and one-way Notion-to-PostgreSQL importer.
- `apps/courage`, `packages/courage`, `packages/agent-*` — Courage, the WhatsApp bot (Bun runtime and `bun test`), and its engine. See [apps/courage/README.md](apps/courage/README.md).
- `tooling/` — Local infrastructure helpers (e.g., Podman PostgreSQL 18.7 script).
- `docs/` — Architecture, design language, quality gates, runbooks, ADRs, learning guides, specs, and plans.

## How To Navigate This Repo

Load deeper docs only when working in that area:

- [docs/architecture/overview.md](docs/architecture/overview.md) — monorepo boundaries, data flows, and ownership seams.
- [docs/adr/0001-notion-postgres-boundary.md](docs/adr/0001-notion-postgres-boundary.md) — Notion mapping, Prisma models, publication rules, and scheduled sync invariants.
- [docs/design/philosophy.md](docs/design/philosophy.md) & [docs/design/constraints.md](docs/design/constraints.md) — visual language, token rules, and automated UI guardrails (load before any UI, CSS, or component change).
- [docs/quality/gates.md](docs/quality/gates.md) — pre-commit hooks, CI jobs, active type gate, and recurring failure modes.
- [docs/runbooks/development.md](docs/runbooks/development.md) — local PostgreSQL setup, Prisma migrations, and Notion CLI commands.
- [docs/runbooks/deployment.md](docs/runbooks/deployment.md) — Vercel monorepo environments (Preview, Staging, Production), smoke tests, and promotion workflow.
- [apps/web/AGENTS.md](apps/web/AGENTS.md) — Next.js 16.5 workspace rules and upgrade reminders.
- [CONTRIBUTING.md](CONTRIBUTING.md) — branch flow (`feature/*` -> `staging` -> `main`) and PR checklist.

## Commands

```bash
# Install & local development
bun install
bun run doctor                  # Check Node/env/Prisma setup and catch remote-DB footguns
bun run dev                     # Start Next.js web app (port 3000)
mise run dev                    # Start local PostgreSQL + Next.js in parallel

# Quality gates (offline, no credentials required)
bun run check:all               # format:check + lint + db:validate + typecheck + test
bun run format                  # Apply Prettier formatting
bun run lint                    # ESLint across apps/ and packages/
bun run db:validate             # Validate Prisma schema
bun run typecheck               # Generate Prisma client + tsc across all workspaces
bun run test                    # Node native test runner (unit, Notion contract, design guardrails)
bun run build                   # Generate Prisma client + Next.js production build

# Database & Notion (Notion is the single source of truth; same command locally and in CI)
bun run db:up                   # Start local PostgreSQL 18.7 container (auto-detects podman or docker)
bun run db:check                # Verify PostgreSQL connection
bun run db:migrate:status       # Inspect migration status
bun run db:migrate:dev          # Create and apply a local Prisma migration
bun run notion:schema           # Inspect a single Notion database/data source
bun run notion:schema:check     # Validate all 3 mapped live Notion sources against contract
bun run notion:bootstrap        # Deterministic pipeline: schema check -> migrate -> Notion sync (localhost-only by default)
bun run notion:snapshot         # Capture sanitized (mapped-fields-only) Notion snapshot for offline replay
bun run notion:sync             # Run one-way Notion -> PostgreSQL sync directly
```

## Non-Negotiable Rules

- **Check both runtimes for TypeScript changes:** `apps/web` compiles through Next.js Turbopack (`transpilePackages`), while CLI scripts and tests run directly on Node's native TypeScript type-stripping (`.ts` extensions required on relative imports in `packages/*`). Verify `bun run typecheck`, `bun run test`, and `bun run build` after changing imports or compiler options.
- **Respect package boundaries:** `packages/db` owns Prisma schema/migrations and the DB singleton; `packages/notion` owns the Notion schema contract, drift checks, and sync importer; `apps/web` imports `@lesslonely/db` and `@lesslonely/notion` instead of reaching across relative paths into `generated/`.
- **Encode UI rules, never deviate silently:** Before editing UI or tokens, follow [docs/design/constraints.md](docs/design/constraints.md). Always use `shadcn/ui` primitives from `@/components/ui/*` (`bun run shadcn -- add <component>`) and `@/components/reui/*` rather than reinventing controls. Automated checks in `apps/web/lib/design-guardrails.test.ts` fail on raw HTML controls in `apps/web/app/**`, competing UI kits, raw color literals, off-theme Tailwind palettes, extra fonts/icon libraries, missing dark tokens, bare `.toLocale*` date formatting, or duplicate `<h1>` tags.
- **Never edit applied Prisma migrations:** Any change to `packages/db/prisma/schema.prisma` must include a new migration under `packages/db/prisma/migrations/` (enforced by CI).
- **Keep Notion contract and sync in lockstep:** `packages/notion/src/contract.ts` is the single source of truth for Notion source IDs, property IDs/types, and approved category colors (`NOTION_CATEGORY_COLORS`). Update contract, sync, tests, and `apps/web/app/globals.css` together.
- **Investigation before edits on diagnosis questions:** When asked "why" something failed, explain the cause and evidence before making changes unless a fix was explicitly requested.
- **Low-overhead Neon dev branches for feature work (free-tier aware):** When a contributor with Neon access starts feature or schema work locally, proactively offer to check `neonctl branches list` in `lesslonely-nonprod` (10-branch / 100 CU-hour free-tier cap; never touch `lesslonely-prod`), create a task-named branch (`dev-<handle>-<feature-slug>` off `staging`), wire its pooled `DATABASE_URL` and direct `DIRECT_URL` into gitignored `.env.local`, remember the branch for the task, and offer to delete it once the PR merges (see [docs/runbooks/development.md](docs/runbooks/development.md)). Always confirm before creating/deleting remote branches or editing `.env.local`.
- **No real people in Courage code:** never commit real phone numbers, WhatsApp IDs, group IDs or server addresses. Tests use `555-01xx` numbers.
- **Credentials and environment safety:** Keep secrets in gitignored `.env.local`, GitHub Actions secrets, or scoped Vercel environment variables. Never commit credentials or point local commands at Production ([lesslonely.to](https://lesslonely.to)) without explicit confirmation.

## Completion And Permissions

- **Safe to run and iterate locally without asking:** `bun run format`, `bun run format:check`, `bun run lint`, `bun run db:validate`, `bun run typecheck`, `bun run test`, and `bun run build`. All test suites use local fixtures and mocked HTTP/DB adapters with zero external network calls or credentials.
- **Require explicit authorization before running:** `bun run notion:bootstrap` / `bun run notion:sync` / `bun run notion:snapshot` (live Notion reads / DB writes), `bun run db:migrate:deploy` against remote/Neon databases, `bun run deploy:preview` / `bun run deploy:prod`, `vercel schedules invoke`, `git push`, PR creation, or moving/changing production domains.
- **Definition of done:** Finish the requested change, run the applicable verification gates (`bun run check:all` and `bun run build` for code/config changes), fix failures caused by the change, and report any unverified commands or credential blockers honestly.

## Keep The Harness Fresh

- If a failure repeats in review or CI, encode a mechanical check (`design-guardrails.test.ts`, `schema-check.test.ts`, ESLint, or CI) and record the rule in the matching topic doc.
- If a workspace command or boundary changes, update this file and its linked source doc in the same PR.
- Add new durable specs under `docs/specs/` and execution/migration plans under `docs/plans/` rather than bloating this file.
