# Contributing to lesslonely.to

Thanks for helping build **One Less Lonely Winter**! This repository is a Bun workspaces monorepo containing the website, database schema, Notion sync tooling, and project documentation.

## Quick Setup

1. Install prerequisites (`bun@1.4.5` and Node `22.18+`, or run `mise install`).
2. Install dependencies and verify your local setup:
   ```bash
   bun install
   bun run doctor
   ```
3. Copy `.env.example` to `.env.local` at the repository root, add a read-only `NOTION_TOKEN` (or use a saved Notion snapshot), start local PostgreSQL, and run the deterministic Notion bootstrap (the exact same command CI runs):
   ```bash
   cp .env.example .env.local
   mise run postgres
   bun run notion:bootstrap
   ```
   (See [docs/runbooks/development.md](docs/runbooks/development.md) for live vs `--from-snapshot` details.)
4. Run the full verification suite before opening a PR:
   ```bash
   bun run check:all
   ```

## Branching & Deployment Flow

We promote changes safely from PR Preview -> Staging -> Production:

1. **Create a feature branch** off `staging` (or fork the repository if you are an external contributor):
   ```bash
   git checkout staging
   git pull origin staging
   git checkout -b feat/your-change
   ```
2. **Open a Pull Request targeting `staging`.**
   - GitHub Actions runs format, lint, Prisma schema validation, typecheck, unit tests, design guardrails, and a full production build.
   - Vercel creates a **Preview deployment** backed by a non-production database so reviewers can test UI and data changes safely.
3. **Merge to `staging`.**
   - Vercel deploys the `staging` branch to the **Staging** environment (connected to the staging Neon database + read-only `NOTION_TOKEN`).
   - Verify end-to-end Notion sync and UI in Staging.
4. **Promote `staging` -> `main` (Production).**
   - Open a promotion PR from `staging` into `main`. Once CI passes and a maintainer approves, merging to `main` deploys to Production and runs pending Prisma migrations automatically.

## Key Guardrails

- **Design system:** Read [docs/design/philosophy.md](docs/design/philosophy.md) and [docs/design/constraints.md](docs/design/constraints.md) before modifying UI. Automated rules (`apps/web/lib/design-guardrails.test.ts`) prevent raw hex colors, off-theme Tailwind palettes, extra fonts/icon libraries, and unsafe date formatting.
- **Database migrations:** Never edit existing applied migrations. Update `packages/db/prisma/schema.prisma` and create a new migration with `bun run db:migrate:dev`.
- **Notion schema changes:** Update `packages/notion/src/contract.ts`, `packages/notion/src/sync.ts`, and unit tests together. If you have a read-only `NOTION_TOKEN`, run `bun run notion:schema:check` before opening the PR.
- **Documentation & agents:** See [AGENTS.md](AGENTS.md) for the task-routed engineering harness and doc index.
