# Deployment & Environments Runbook

This runbook covers the Vercel monorepo setup, safe promotion from PR Preview -> Staging -> Production, GitHub branch protection, and post-deploy smoke tests.

## Environment Topology

| Environment    | Git Source       | Vercel Target                         | Database (Neon)                                      | `NOTION_TOKEN`                                |
| -------------- | ---------------- | ------------------------------------- | ---------------------------------------------------- | --------------------------------------------- |
| **Preview**    | Any PR branch    | Vercel Preview                        | `lesslonely-nonprod` (`preview` branch)              | Optional Preview-only read-only token         |
| **Staging**    | `staging` branch | Vercel Custom Environment (`staging`) | `lesslonely-nonprod` (`staging` branch)              | Read-only Notion token (scoped to Staging)    |
| **Production** | `main` branch    | Vercel Production (`lesslonely.to`)   | `lesslonely-prod` (`main` branch — isolated project) | Read-only Notion token (scoped to Production) |

**Rule:** Never share a database between Preview, Staging, and Production. Vercel runs `bun run build && bun run prisma:migrate:deploy` (`apps/web/vercel.json`) on every deploy, so sharing a database would allow a Preview PR migration to alter Staging or Production.

**Neon Free-Tier Isolation (2 Projects):** Neon's free tier grants **100 CU-hours/month**, **10 branches**, and **1 GB storage per project** (up to 100 free projects per account, with 5-minute scale-to-zero). Keeping **Production in its own Neon project (`lesslonely-prod`)** and **Staging + Preview + developer `dev-*` branches in a second free project (`lesslonely-nonprod`)** ensures a busy dev/staging cycle can never exhaust Production's 100 CU-hour monthly compute allowance (hourly Production sync uses ~15 CU-hours/month at 0.25 CU, leaving ~85 CU-hours for site traffic) while giving non-prod its own full 100 CU-hours and 10-branch budget (`staging`, `preview`, plus up to 8 active `dev-*` branches).

**Search indexing guard:** `apps/web/app/robots.ts` disallows all crawlers whenever `VERCEL_ENV !== "production"`, so custom staging domains (e.g., `staging.lesslonely.to`) are not indexed by search engines.

## One-Time Setup Checklist (Vercel + GitHub + Neon)

### 1. Vercel Project Settings (Monorepo)

In the Vercel dashboard (or via `vercel` CLI) for `lesslonelyto/lesslonely.to`:

1. **Settings -> Build and Deployment -> Root Directory:** Set to `apps/web` with **"Include files outside the root directory in the Build Step"** enabled (`sourceFilesOutsideRootDirectory: true`) and **Node.js Version** pinned to `22.x`:
   ```sh
   vercel project update lesslonely.to --scope lesslonelyto \
     --root-directory apps/web \
     --source-files-outside-root-directory \
     --node-version 22.x
   ```
   - Vercel installs from the monorepo root `bun.lock`, uses `apps/web/vercel.json` automatically (`bun run build && bun run prisma:migrate:deploy`), and resolves workspace dependencies (`@lesslonely/db`, `@lesslonely/notion`).
   - If `Root Directory` is left at `.` (repo root), Production builds fail with `[NEXT_NO_VERSION] No Next.js version detected`.
2. **Ignored Build Step (`ignoreCommand` in `apps/web/vercel.json`, which overrides the dashboard setting):**
   - **Previews are skipped** (`test "$VERCEL_ENV" = preview`) while Preview environment variables are not configured (all 5 runtime env vars currently target `production` only). Without them the migration step fails, which is what a preview build of this repository did when this check was missing. Once the `lesslonely-nonprod` Neon project and Preview variables exist, remove that first part of the command.
   - **Production builds run only when `@lesslonely/web` is affected**, using `tooling/affected.mjs`. See [Affected-Only Builds](../quality/gates.md#affected-only-builds).
3. **Settings -> Environments -> Create Custom Environment (`staging`):**
   - Connect branch: `staging`.
   - Assign a dedicated domain (e.g., `staging.lesslonely.to` or Vercel-assigned staging domain).
   - Set environment variables scoped to `staging`:
     - `DATABASE_URL` (Staging Neon **pooled** URL)
     - `DIRECT_URL` (Staging Neon **direct** URL for Prisma migrations)
     - `NOTION_TOKEN` (read-only Notion integration token)
4. **Preview & Production Environment Variables:**
   - Ensure `Preview` and `Production` each have their own isolated `DATABASE_URL` and `DIRECT_URL`.
   - Ensure `Production` has `NOTION_TOKEN`.

### Vercel CLI Diagnostics & Redeploy

```sh
vercel whoami                                                            # Verify active team (lesslonelyto)
vercel project inspect lesslonely.to --scope lesslonelyto                # Confirm Root Directory, Node version, Git branch
vercel ls lesslonely.to --scope lesslonelyto                             # List recent deployments
vercel inspect <deployment-id-or-url> --logs --scope lesslonelyto        # Inspect build & prisma migrate deploy logs
vercel redeploy <deployment-id-or-url> --scope lesslonelyto              # Rebuild an existing commit after settings fixes
```

- **Node.js major version drift:** Open `engines.node` ranges (like `>=22.18.0`) cause Vercel to log a warning and auto-upgrade to newer major versions (e.g. `26.x`). Keep Vercel `nodeVersion` pinned to `22.x` to match `mise.toml` and CI.

### 2. GitHub Repository Settings

1. **Create the `staging` branch** from `main` and push it (`git checkout -b staging && git push -u origin staging`).
2. **Add Actions Secret** in **Settings -> Secrets and variables -> Actions**:
   - `NOTION_TOKEN` — read-only Notion integration token (enables the 6-hour `Notion Schema Drift Check` workflow and trusted PR schema validation).
3. **Configure Branch Protection Rulesets** for both `main` and `staging`:
   - Require pull requests before merging (at least 1 approving review for `main`; Code Owners review for schema/infra/design paths).
   - Require status checks to pass before merging:
     - `Format, Lint, Typecheck & Test`
     - `Production Build`
     - `Prisma Migration Guard`
   - Disallow force pushes and branch deletions.

## Safe Promotion Workflow

1. **Feature PR -> `staging`:**
   - Contributors open PRs targeting `staging`.
   - Wait for GitHub Actions CI + Vercel Preview deployment to turn green.
   - Review UI changes visually on the Preview URL (mobile + desktop, light + dark).
2. **Staging soak:**
   - Merge into `staging`. Vercel deploys the Staging environment and applies any new Prisma migrations to the Staging Neon database.
   - If the PR touches Notion sync or Prisma schema, verify a Staging sync completes cleanly and inspect rendered events/hosts on Staging.
3. **Staging -> `main` (Production):**
   - Open a promotion PR from `staging` into `main`.
   - Once CI passes and a maintainer approves, merge to `main`.
   - Vercel builds `apps/web`, runs `bun run prisma:migrate:deploy` against Production `DIRECT_URL`, and promotes the deployment atomically (a failed migration fails the deployment without serving broken code).

## Scheduled Notion Sync on Vercel

- `apps/web/vercel.json` schedules the private Vercel function `apps/web/app/api/sync/route.ts` at the top of every hour (`0 * * * *` UTC). Vercel authenticates invocations automatically.
- Trigger a manual Production refresh (requires explicit authorization):
  ```sh
  mise exec -- vercel schedules invoke sync-notion --environment production --scope lesslonelyto
  mise exec -- vercel schedules executions list sync-notion --scope lesslonelyto
  ```
- Future enhancement: signed Notion webhooks for near-real-time updates while keeping the hourly schedule as reconciliation.

## Vercel Preview Smoke Tests

### Calendar Smoke Test

1. Use a disposable PostgreSQL database and scope both `DATABASE_URL` and `DIRECT_URL` to the Vercel Preview target.
2. With the database empty, deploy a preview from `apps/web` (or with Vercel Root Directory = `apps/web`):
   ```sh
   mise exec -- vercel deploy --environment preview --scope lesslonelyto
   ```
   Save the returned URL as `$preview_url`. Fetch `/` and verify `"No events yet."`:
   ```sh
   mise exec -- vercel curl / --deployment "$preview_url" -- --fail --silent --show-error
   ```
3. Insert smoke fixtures into the disposable database, then repeat the request:
   ```sql
   INSERT INTO "Event" ("notionId", "editedAt", "hasNotionPage", name, description, "startsAt")
   VALUES
     ('00000000-0000-4000-8000-000000000001', now(), true, 'Smoke Late', '', '2027-01-16 00:00:00+00'),
     ('00000000-0000-4000-8000-000000000002', now(), true, 'Smoke Early', '', '2027-01-15 00:00:00+00'),
     ('00000000-0000-4000-8000-000000000003', now(), true, 'Smoke Undated', '', NULL),
     ('00000000-0000-4000-8000-000000000004', now(), false, 'Smoke Hidden', '', NULL);
   ```
4. Verify the visible list contains `Smoke Early`, `Smoke Late`, and `Smoke Undated` in that order, with `Smoke Hidden` absent. `Smoke Early` should display January 14 at 7:00 PM Toronto time, and `Smoke Undated` should show `"Date to be announced."`.

### Private Schedule Smoke Test

Use the same disposable database and a Preview-only `NOTION_TOKEN` with read access to the three Notion data sources. Run the calendar fixture check first because a successful sync sets `hasNotionPage = false` on rows missing from Notion.

Set `$vercel_user_id` to the Vercel user who deployed the preview from the CLI and confirm their current CLI preview targets the disposable database (omitting `--user` defaults to Production):

```sh
mise exec -- vercel schedules list --user "$vercel_user_id" --scope lesslonelyto
mise exec -- vercel schedules invoke sync-notion --user "$vercel_user_id" --scope lesslonelyto
mise exec -- vercel schedules executions list sync-notion --user "$vercel_user_id" --scope lesslonelyto
```

Confirm the execution succeeded, verify an expected Notion event has `hasNotionPage = true` by UUID while the smoke fixtures have `hasNotionPage = false`, and re-fetch `/` to confirm the imported event renders. (Execution status alone does not prove writes because the advisory lock exits early if another sync is running.)
