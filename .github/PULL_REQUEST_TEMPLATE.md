## Summary

- What changed and why:

## Target Environment

- [ ] Targeting `staging` (default for features and schema changes)
- [ ] Promoting `staging` -> `main` (Production release)
- [ ] Urgent hotfix directly to `main` (explain why above)

## Checklist

- [ ] Ran `bun run check:all` locally (format, lint, Prisma validate, typecheck, tests).
- [ ] **UI / Design changes:** Verified against [`docs/design/constraints.md`](https://github.com/lesslonelyto/lesslonely.to/blob/main/docs/design/constraints.md) (no off-theme colors/fonts/icons; checked mobile `390px` + desktop `1280px` and light/dark themes on Preview).
- [ ] **Database / Notion changes:** Included Prisma migration under `packages/db/prisma/migrations/` and updated `packages/notion/src/contract.ts` + tests.
- [ ] **Docs / Harness:** Updated relevant docs under `docs/` if commands, architecture, or constraints changed.

## Preview / Visual Evidence

<!-- Paste the Vercel Preview URL and screenshots if this PR changes UI. -->
