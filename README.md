# lesslonely.to

A Toronto event calendar for One Less Lonely Winter.

Production is at [lesslonely.to](https://lesslonely.to). Vercel deploys pushes to `main` from [GitHub](https://github.com/lesslonelyto/lesslonely.to). The previous static site is in Git history.

Vercel applies pending Prisma migrations after the Next.js build succeeds. A migration failure fails the deployment. Set `DIRECT_URL` to the target environment’s direct PostgreSQL URL and `DATABASE_URL` to its app connection URL. Give Preview and Production separate databases.

## Next.js preview

Run `mise install` and `mise exec -- bun install`. Configure PostgreSQL below, then run `mise run dev` to start PostgreSQL and Next.js in parallel. The preview runs on port 3000. Bun manages dependencies and runs package scripts. Next.js and the project scripts use Node.js. `mise run shadcn -- --version` runs the pinned project CLI.

### Get Involved form follow-up

Set `TALLY_WEBHOOK_SECRET` and a sending-enabled `RESEND_API_KEY` in `.env.local` for a local test and in the Vercel Production environment before deploying. Publish the Resend template with alias `get-involved-follow-up`, a sender on a verified domain, and a subject. The Tally form needs one required field labeled `Name` and one required Email block. The webhook sends to that address and passes `Name` as `respondentName`.

In the published Tally form, open **Integrations → Webhooks → Connect**. Set the endpoint URL to `https://lesslonely.to/webhooks/get-involved-form-submission` and paste the `TALLY_WEBHOOK_SECRET` value into **Add a signing secret**. Leave the custom HTTP headers blank. [Tally webhook setup](https://tally.so/help/webhooks)

To test before deploying, run `mise exec -- bun run dev` and `ngrok http 3000` in separate terminals. Use the ngrok HTTPS forwarding URL with `/webhooks/get-involved-form-submission` appended as the Tally endpoint. Submit the form with your own email address and look for HTTP `204` in Tally’s events log and for the personalized email in your inbox. Update the webhook to the production URL after deploying. [ngrok webhook testing](https://ngrok.com/docs/share-localhost/webhooks)

### Code checks

`bun install` installs the Git hook in local checkouts. Before each commit, Husky lints and formats staged files, then runs the project type check and tests.

Run `mise exec -- bun run lint`, `mise exec -- bun run format:check`, `mise exec -- bun run typecheck`, or `mise exec -- bun run test` to check manually. Run `mise exec -- bun run format` to apply formatting.

The npm entry point is `mise exec -- npm test`. Node 24 runs the TypeScript tests with its built-in test runner and type stripping. Run `mise exec -- npm run typecheck` as well to check test and application types. The date tests use fixed inputs, and the pagination test stubs Notion and the database. Neither test suite needs credentials.

### Calendar smoke test on Vercel Preview

1. Use a disposable PostgreSQL database and scope both of its connection URLs to the Vercel Preview target. The deployment applies migrations using `DIRECT_URL`.
2. With the database empty, run `mise exec -- vercel deploy --environment preview --scope lesslonelyto`. Use the URL returned by this deploy as `$preview_url`. Fetch the rendered page with `mise exec -- vercel curl / --deployment "$preview_url" -- --fail --silent --show-error` and check for “No events yet.”
3. Run this SQL against the disposable database, then repeat the request.

   ```sql
   INSERT INTO "Event" ("notionId", "editedAt", "hasNotionPage", name, description, "startsAt")
   VALUES
     ('00000000-0000-4000-8000-000000000001', now(), true, 'Smoke Late', '', '2027-01-16 00:00:00+00'),
     ('00000000-0000-4000-8000-000000000002', now(), true, 'Smoke Early', '', '2027-01-15 00:00:00+00'),
     ('00000000-0000-4000-8000-000000000003', now(), true, 'Smoke Undated', '', NULL),
     ('00000000-0000-4000-8000-000000000004', now(), false, 'Smoke Hidden', '', NULL);
   ```

4. Check that the visible list contains Early, Late, and Undated in that order, with Hidden absent. Early should show January 14 at 7 p.m. Toronto time, and Undated should show “Date to be announced.”

This checks the rendered response from the async Server Component and its database query. [Next.js testing guidance](https://nextjs.org/docs/app/guides/testing) · [Vercel CLI preview deployments](https://vercel.com/docs/projects/deploy-from-cli)

### Private schedule smoke test on Vercel Preview

Use the same disposable database and a Preview-only `NOTION_TOKEN` with read access to the three mapped Notion sources. The importer uses fixed source and property IDs, so the test reads the existing sources and writes their snapshot to the disposable database. Redeploy the preview after configuring its token. Run the calendar fixture checks first because a successful sync deactivates rows missing from Notion.

Set `$vercel_user_id` to the ID of the Vercel user who deployed the preview from the CLI. The selector targets that user's CLI preview schedules. Before invoking, confirm that their current CLI preview for this project is the one wired to the disposable database. The CLI defaults to Production if you omit the selector.

```sh
mise exec -- vercel schedules list --user "$vercel_user_id" --scope lesslonelyto
mise exec -- vercel schedules invoke sync-notion --user "$vercel_user_id" --scope lesslonelyto
mise exec -- vercel schedules executions list sync-notion --user "$vercel_user_id" --scope lesslonelyto
```

Match the invocation to a successful execution, then verify the database contains an expected Notion event with `hasNotionPage = true` by its page UUID and the smoke fixtures have `hasNotionPage = false`. Fetch the calendar again to confirm it shows the imported event. A successful execution alone doesn't prove the import wrote rows because the importer can exit early when another sync holds the lock. [Vercel Schedules documentation](https://vercel.com/docs/schedules)

### Local PostgreSQL

Both the local container and the Neon project use PostgreSQL 18.7. On macOS, start the Podman VM with `podman machine start` if it is stopped. Run `mise run postgres` (or `mise run pg`) to create or start the container. It listens on `127.0.0.1:54329` and stores data in the `lesslonely-postgres` volume.

Copy the `DATABASE_URL` from `.env.example` into `.env.local`. For local work, confirm it points to `127.0.0.1:54329` and leave `DIRECT_URL` unset in both `.env.local` and your shell. Prisma migrations prefer `DIRECT_URL` when set. The connection check and Notion sync use `DATABASE_URL`. For Neon, use the pooled `DATABASE_URL` for app traffic and a direct `DIRECT_URL` for migrations.

Check whether the Podman VM and container are running, then verify the database connection.

```sh
podman machine list
podman ps -a --filter name=lesslonely-postgres
mise exec -- bun run db:check
```

`db:check` prints the PostgreSQL server version when the connection succeeds. On a fresh database or after pulling new migrations, check migration status, apply pending migrations, and verify the result.

```sh
mise exec -- bun run prisma migrate status
mise exec -- bun run prisma migrate deploy
mise exec -- bun run prisma migrate status
```

### Inspect the Notion schema

Create an internal connection with **Read content** and add it from the **Connections** menu on each of the three original Notion databases. Use `.env.local` for `NOTION_TOKEN` and `NOTION_DATABASE_ID`. If a database contains multiple data sources, also set `NOTION_DATA_SOURCE_ID` for the source being inspected. [Notion developer portal](https://www.notion.so/my-integrations)

Run `mise exec -- bun run notion:schema` to print the property names, stable IDs and types. The sync is mapped to the three One Less Lonely Winter data sources.

### Initial Prisma schema

| Notion database | Prisma fields                                                                                                                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Events          | Name, description, type, URL, categories, external cover image URLs, place JSON, decimal price bounds, and start/end timestamps. Notion date-only events run from 12:00 a.m. on the first day to 11:59 p.m. on the last day in America/Toronto. |
| Event Series    | Name and relations to events and hosts.                                                                                                                                                                                                         |
| Hosts           | Name, type, description, Instagram and Luma calendar URLs, website URL, external display picture URLs, and relations to events and series.                                                                                                      |

Page-backed models use the Notion page UUID as their key and track the source edit timestamp and whether the latest successful sync found the page (`hasNotionPage`). An event can belong to one series. Event–host, series–host, and event–category links use join tables. `EventCategory` stores each Notion Categories option by its option ID with its name and color name. Notion-hosted file URLs expire, so only external URLs are persisted. The first list renders every event with `hasNotionPage = true`, including undated events.

### Event pricing in Notion

Leave `Price (min)` and `Price (max)` blank for free events or when pricing is unknown. Enter the known CAD ticket price or range for paid events.

### Synchronization

To import into your local database, apply the migrations above and add `NOTION_TOKEN` to `.env.local`. The Notion connection needs **Read content** access to the original Events, Event Series, and Hosts databases. The sync uses the mapped source IDs. `NOTION_DATABASE_ID` and `NOTION_DATA_SOURCE_ID` are for schema inspection.

```sh
mise exec -- bun run notion:sync
```

The importer reads all three Notion sources, validates mapped property IDs and types, and applies the result atomically to `DATABASE_URL`. After a complete read, it sets `hasNotionPage = false` on missing rows, including local fixtures absent from Notion. The same command can backfill Neon when `DATABASE_URL` points there.

Existing category labels use the default badge color until the first successful sync after the category migration fills in their Notion option IDs and colors.

- `vercel.json` schedules the private Vercel sync function at the top of every hour (UTC). Vercel authenticates the invocation. Both the function and the local `notion:sync` script need `NOTION_TOKEN` and `DATABASE_URL`. The calendar itself only needs `DATABASE_URL`.
- Run `mise exec -- vercel schedules invoke sync-notion --environment production --scope lesslonelyto` for a production refresh. Check its result with `mise exec -- vercel schedules executions list sync-notion --scope lesslonelyto`.
- For quicker updates, the proposed next step is a signed Notion webhook for page, relation, and schema changes. Verify the signature and use the event to trigger a fresh read. Keep the hourly reconciliation to recover missed deliveries.
