# Quality Gates

## Required Commands

```bash
# Single command covering all offline gates
bun run check:all

# Individual gates
bun run format:check   # Prettier check across repo (including Tailwind class sorting)
bun run lint           # ESLint (Next.js core-web-vitals + TypeScript + monorepo boundary rules + Prettier)
bun run db:validate    # Prisma schema validation
bun run typecheck      # Prisma generate + tsc --noEmit across @lesslonely/db, @lesslonely/notion, @lesslonely/web (with next typegen)
bun run test           # Node native test runner: unit tests, Notion contract tests, design guardrails
bun run build          # Prisma generate + Next.js production build
```

CI and Vercel only typecheck, test and build the workspaces a change affects (see [Affected-Only Builds](#affected-only-builds)). The commands above always cover the whole repository.

All commands above run **100% offline** with disposable mocks/fixtures and require zero external credentials.

## Active Type Gate

- **`tsc --noEmit` + `next typegen`** across all three workspaces (`packages/db`, `packages/notion`, `apps/web`).
- **Dual-runtime check:** Because CLI scripts and `node --test` execute TypeScript directly via Node's native type-stripping (Node 22.18+ / 24), while `apps/web` compiles through Next.js Turbopack, always verify `bun run typecheck`, `bun run test`, and `bun run build` after changing imports, workspace exports, or `tsconfig*.json`.

## Pre-Commit Hook (Husky)

Installed automatically by `bun install` (`.husky/install.mjs` skips CI and production installs). Before each commit, `.husky/pre-commit` runs:

1. `lint-staged` — ESLint `--fix` and Prettier `--write` on staged files.
2. `bun run db:validate` — Validates `packages/db/prisma/schema.prisma`.
3. `bun run typecheck` — Checks all workspaces after regenerating Prisma types.
4. `bun run test` — Runs unit tests, Notion contract tests, and design-system guardrails.

## GitHub Actions CI

Because `lesslonelyto/lesslonely.to` is a public repository, GitHub Actions runs free on standard `ubuntu-latest` runners.

### `.github/workflows/ci.yml` (runs on all PRs, and pushes to `staging` and `main`)

| Job                                                 | What It Verifies                                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Find Affected Workspaces` (`changes`)              | Runs `tooling/affected.mjs` to list the workspaces the change touches                                                                            |
| `Format, Lint, Typecheck & Test` (`quality`)        | Always: `bun install --frozen-lockfile`, `format:check`, `lint`, `db:validate`, `test:tooling`. Affected workspaces only: `typecheck` and `test` |
| `Production Build` (`build`)                        | Full `bun run build`, only when `@lesslonely/web` is affected                                                                                    |
| `Prisma Migration Guard` (`prisma-migration-check`) | Fails PRs that edit `packages/db/prisma/schema.prisma` without adding a migration under `packages/db/prisma/migrations/`                         |
| `CI Gate` (`ci-gate`)                               | Fails if any job above failed or was cancelled; skipped jobs pass. Use this one as the required check in branch protection                       |

### Affected-Only Builds

`tooling/affected.mjs` compares a change with its base commit. A workspace is affected when its own files change, or when a workspace it depends on (from `package.json`) is affected. New workspaces need no extra setup beyond `typecheck` and `test` scripts.

- **Root files such as `package.json`, `bun.lock` and `tsconfig.base.json` affect everything.** So does any root file the script does not recognize, or a base commit it cannot find.
- **Docs affect no workspace.** Markdown inside a workspace counts as part of that workspace.
- **Vercel** runs the same script through `ignoreCommand` in `apps/web/vercel.json`, so changes that cannot affect the website do not redeploy it.

### `.github/workflows/notion-schema-check.yml` (schedule every 6h + manual + relevant PRs)

| Job                                                                             | What It Verifies                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Validate Notion Schema & End-to-End Sync (Postgres 18.7)` (`notion-bootstrap`) | Spins up an ephemeral `postgres:18.7` container and runs the exact same `bun run notion:bootstrap` command used locally (schema check -> `prisma migrate deploy` -> live `syncNotion()`). Opens/updates a `notion-schema-drift` GitHub Issue on failure and auto-closes it when resolved. Skips safely on fork PRs where `NOTION_TOKEN` is unavailable. |

## Common Failures & Fixes

- **Node native test runner fails to import a `.ts` module** -> Use explicit `.ts` file extensions on relative imports inside `packages/*` and avoid TypeScript-only runtime syntax (such as `enum` or parameter properties) that Node type-stripping rejects.
- **`LL-DS-01` / `LL-DS-02` design guardrail failure** -> Replace raw hex/Tailwind palette utilities (`bg-blue-500`, `text-[#...]`) with semantic tokens from `apps/web/app/globals.css`. See [docs/design/constraints.md](../design/constraints.md).
- **`LL-DS-07` Notion category color mismatch** -> Keep `NOTION_CATEGORY_COLORS` in `packages/notion/src/contract.ts` and `[data-event-category-color="..."]` blocks in `apps/web/app/globals.css` in sync.
- **Prisma migration guard fails on PR** -> Run `bun run db:migrate:dev` locally and commit the generated SQL migration under `packages/db/prisma/migrations/`.
- **`bun.lock` out of date in CI (`--frozen-lockfile`)** -> Run `bunx bun@1.4.5 install` (or `mise exec -- bun install`) and commit the updated `bun.lock`. Older system Bun (`1.3.x`) drops nested `overrides` in `package.json`.
- **Vercel deploy fails with `[NEXT_NO_VERSION]`** -> Verify Vercel project `Root Directory` is `apps/web` and `sourceFilesOutsideRootDirectory` is enabled (`vercel project inspect lesslonely.to --scope lesslonelyto`). See [docs/runbooks/deployment.md](../runbooks/deployment.md).
- **MapLibre worker crash (`Worker failed to load`) in Next.js 16 Turbopack** -> Keep `maplibre-gl` pinned to `5.x` (self-contained inline worker) with named imports; `6.x` breaks Turbopack worker bundling. Enforced by `apps/web/lib/event-map.test.ts`.
- **Blank page or missing client chunks during local dev** -> Restart `bun run dev` after running `bun run build` (which overwrites `apps/web/.next/`), and always open `http://localhost:3000` (not `127.0.0.1:3000`).
