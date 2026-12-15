# apps/web/AGENTS.md

Scoped guidance for `@lesslonely/web`. Start with the root [AGENTS.md](../../AGENTS.md) for monorepo commands and global rules.

- Load [docs/design/philosophy.md](../../docs/design/philosophy.md) and [docs/design/constraints.md](../../docs/design/constraints.md) before changing components, layouts, or `app/globals.css`.
- **Strict shadcn/ui-first (`LL-DS-11`):** Never reinvent buttons, dialogs, inputs, selects, textareas, tabs, popovers, or badges in `app/**`. Always compose from `@/components/ui/*` (install missing components with `bun run shadcn -- add <component>`) and `@/components/reui/*`.
- **Visual verification before done:** Never ship UI changes on unit tests and `next build` alone — inspect rendered `http://localhost:3000` (not `127.0.0.1`) at desktop (`1280px`) and mobile (`390px`) with zero console errors and zero horizontal overflow. Restart `bun run dev` if you ran `bun run build`.
- **MapLibre GL v5 & lazy loading:** Keep `maplibre-gl` on `5.x` (inline worker required for Next.js 16 Turbopack; `6.x` crashes with `Worker failed to load`), always lazy-load the map via `next/dynamic` (`ssr: false`), and keep `ThemeProvider` scoped with `storageKey="lesslonely-theme"`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
