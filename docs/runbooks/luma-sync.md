# Updating Notion from Luma

Organizers edit events on the [campaign's Luma calendar](https://luma.com/lesslonelyto), but the website reads from Notion. `packages/luma` brings Notion up to date in two steps, with a person reviewing the list in between.

## Who Owns What

- **Luma owns the facts:** name, time, place, cover image, price and type. Hosts are only ever added.
- **People own the words:** existing descriptions, categories and series are never changed.
- **Nothing is deleted.** Events that are missing or private on Luma are listed for a person to check.
- **Addresses that Luma shows only to guests are never copied,** and neither are the details of private events.

## 1. Make the List (Read-Only)

```bash
bun run notion:snapshot
bun run luma:preview --snapshot <notion-snapshot.json> --out <folder>
```

This writes `plan.md` (for reading) and `plan.json` (for step 2). Useful options:

- `--hold <slug,slug>` leaves new events out until someone decides.
- `--drafts <file.json>` supplies descriptions and categories for new events.
- `--from-pull <luma-pull.json>` replays saved Luma data without contacting Luma.

## 2. Write the Approved List

```bash
node packages/luma/src/cli/apply.ts --plan <plan.json> --snapshot <notion-snapshot.json>
```

Without `--approve` this only prints what it would write, plus an approval code for that exact plan. **After a maintainer approves the list,** add `--token-file <file> --approve <code>`. The token needs read, insert and update access to the three calendar databases; keep it outside the repository.

It skips events edited since the snapshot, reuses pages that already exist, and records old values in `journal-<code>.jsonl` next to the plan. The website updates at its next hourly sync.

## Limits

Luma's calendar endpoints are public but undocumented, and they start refusing requests (HTTP 429) after a few dozen in a short time. The client spaces out its requests and stops at the first refusal. Wait before trying again.
