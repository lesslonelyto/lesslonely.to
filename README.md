# lesslonely.to

A Toronto event calendar and project monorepo for **One Less Lonely Winter**.

> For agent-oriented commands, repo rules, and deeper project docs, see
> [AGENTS.md](./AGENTS.md).

Production is at [lesslonelyto.vercel.app](https://lesslonelyto.vercel.app). Vercel deploys `main` to Production, `staging` to Staging, and pull requests to Preview environments from [GitHub](https://github.com/lesslonelyto/lesslonely.to). The previous static site is preserved in Git history.

## Repository Layout

```text
.
├── apps/
│   └── web/            # @lesslonely/web — Next.js 16.5 calendar app & /api/sync schedule route
├── packages/
│   ├── db/             # @lesslonely/db — Prisma 7 schema, migrations, generated client & DB check
│   └── notion/         # @lesslonely/notion — Notion schema contract, drift validator & sync importer
├── tooling/            # Local infrastructure helpers (Podman PostgreSQL 18.7)
├── docs/               # Architecture, design system, quality gates, runbooks, ADRs & learning guides
└── .github/            # CI workflows, Notion drift monitor, PR/Issue templates & CODEOWNERS
```

## Quickstart

1. Install runtimes (`bun@1.4.5` and Node `22.18+`, or run `mise install`).
2. Install dependencies:
   ```sh
   bun install
   ```
3. Configure local environment variables:
   ```sh
   cp .env.example .env.local
   ```
4. Start local PostgreSQL (`127.0.0.1:54329`, auto-detects Podman or Docker) and run the deterministic Notion bootstrap (validates schema -> applies migrations -> syncs Notion into local Postgres; also works with a sanitized snapshot via `--from-snapshot`):
   ```sh
   bun run db:up
   bun run notion:bootstrap
   ```
5. Start the web app at `http://localhost:3000`:
   ```sh
   bun run dev
   ```
   (Or run `mise run dev` to start PostgreSQL and Next.js in parallel.)

## Common Commands

| Command                       | Purpose                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `bun run doctor`              | Check Node version, `.env.local` safety, and Prisma setup                     |
| `bun run dev`                 | Start `@lesslonely/web` dev server on port 3000                               |
| `bun run check:all`           | Run format check, lint, Prisma validate, typecheck, and all tests             |
| `bun run build`               | Generate Prisma client and build `@lesslonely/web`                            |
| `bun run test`                | Run unit, Notion contract, and design-guardrail tests (no credentials needed) |
| `bun run db:up`               | Start local PostgreSQL 18.7 container (auto-detects Podman or Docker)         |
| `bun run db:check`            | Verify connection to `DATABASE_URL`                                           |
| `bun run db:migrate:dev`      | Create and apply a new Prisma migration locally                               |
| `bun run notion:bootstrap`    | Validate Notion schema, apply migrations, and sync locally (same in CI)       |
| `bun run notion:schema:check` | Validate all 3 live Notion data sources against the committed contract        |
| `bun run notion:snapshot`     | Save sanitized (mapped-fields-only) Notion snapshot for offline replay        |
| `bun run notion:sync`         | Sync Events, Event Series, and Hosts from Notion into `DATABASE_URL`          |
| `bun run shadcn -- --version` | Run the pinned shadcn CLI for `apps/web`                                      |

## Documentation Map

- [CONTRIBUTING.md](CONTRIBUTING.md) — How to contribute, branching (`staging` -> `main`), and PR checklist.
- [docs/architecture/overview.md](docs/architecture/overview.md) — Package boundaries, Notion-to-Postgres data flow, and code references.
- [docs/design/philosophy.md](docs/design/philosophy.md) & [docs/design/constraints.md](docs/design/constraints.md) — Design language, visual tokens, and automated UI guardrails.
- [docs/quality/gates.md](docs/quality/gates.md) — Local Husky hooks, GitHub Actions CI, and Notion schema drift monitoring.
- [docs/runbooks/development.md](docs/runbooks/development.md) — Local PostgreSQL, Prisma workflow, Notion schema inspection, and sync details.
- [docs/runbooks/deployment.md](docs/runbooks/deployment.md) — Vercel monorepo setup, Preview/Staging/Production environments, and smoke tests.
- [docs/adr/0001-notion-postgres-boundary.md](docs/adr/0001-notion-postgres-boundary.md) — Architecture decision record for the Notion/PostgreSQL boundary.
- [docs/learning/MISSION.md](docs/learning/MISSION.md) — Guided starter lessons for first-time contributors.
