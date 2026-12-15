<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Working with Kai

- Prefer CLI tools and APIs. Ask Kai for access or credentials when needed. If insufficient permissions block an operation Kai can enable, explain which access is needed and pause the affected work until Kai replies.
- Leave Safari viewing and navigation to Kai unless Kai explicitly requests it for the current task.
- For a why-question, investigate and explain the cause and evidence. Make changes only once Kai explicitly asks for a fix, and explain the diagnosis before editing.

## Project context

- Read [README.md](README.md) for local development, Prisma migrations, the production URL, and synchronization commands.
- Read [ADR 0001](docs/adr/0001-notion-postgres-boundary.md) when changing the Notion mapping, Prisma models, publication rules, or scheduled sync.
- For TypeScript changes, check both runtimes. Next.js loads the App Router and private Vercel function through its bundler. The project scripts use Node directly and share the generated Prisma client. Verify type checking, the production build, and the affected scripts after changing imports or compiler options.
- Keep credentials in ignored local environment files or scoped Vercel secrets. Confirm the destination and environment before transferring credentials. Production currently serves the Vercel URL. Moving the custom domain requires a separate decision.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
