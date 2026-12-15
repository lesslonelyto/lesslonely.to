# One Less Lonely Winter — Design Philosophy

**Status:** Canonical Foundation  
**Applies to:** `apps/web` (`lesslonely.to`) and any future public-facing web surfaces in this monorepo  
**Companion technical contract:** [constraints.md](constraints.md)  
**Automated enforcement:** [`apps/web/lib/design-guardrails.test.ts`](../../apps/web/lib/design-guardrails.test.ts)

---

## 1. Core Ideology: Warm Winter Belonging Without Visual Noise

One Less Lonely Winter exists to help people across Toronto and the GTA find real, welcoming community events during the coldest months of the year. The interface should feel like stepping out of the cold into a warm, well-lit room: calm, immediately scannable, honest, and easy to act on from a phone on the TTC.

1. **Content before chrome:** Events, dates, hosts, and clear paths to RSVP are the focal point. Every route uses a single focused reading column (`max-w-xl`) with generous vertical rhythm (`gap-6`) so nothing competes with the event list.
2. **Calm winter atmosphere, crisp legibility:** The frosted winter backdrop (`WinterBackground`) gives the site seasonal warmth and personality without interfering with readability. All event cards, filters, and controls sit on clean semantic surfaces (`bg-background`, `bg-card`, `bg-popover`) with reliable contrast in both light and dark themes.
3. **Community honesty over marketing hype:** Copy is warm, plain, and written in Canadian English (`en-CA`). Times always reflect Toronto local time (`America/Toronto`), prices are shown in `CAD` (or `Free` when blank/zero), and empty states say so plainly ("No events yet.", "No hosts yet."). Never invent fake events, fake urgency badges, or SaaS-style popups.
4. **Accessible and motion-respectful by default:** Keyboard navigation, visible focus rings, screen-reader landmarks, and `prefers-reduced-motion` are built into the foundation. Ambient snow/video effects hide cleanly under `motion-reduce:hidden` and fall back to the static winter gradient.
5. **Encoded in code, not just prose:** Core design invariants (semantic tokens, two-font discipline, single icon library, Notion category color sync, single `<h1>`, reduced-motion compliance, Toronto time formatting) are enforced mechanically in `apps/web/lib/design-guardrails.test.ts` on every commit and pull request.

---

## 2. Visual System

### Atmosphere & Surfaces

- **Winter backdrop:** Owned solely by `.winter-background` in `apps/web/app/globals.css` and `apps/web/app/winter-background.tsx`:
  - Light mode: soft glacial sky gradient (`#E5EDFA -> #B3CAF1 -> #CFDCEF`).
  - Dark mode: calm winter twilight gradient (`#1F2C44 -> #19243A -> #1B2942`).
- **Semantic OKLCH tokens:** All surfaces, borders, text roles, and interactive states come from CSS custom properties in `apps/web/app/globals.css` (`--background`, `--foreground`, `--card`, `--primary`, `--secondary`, `--muted`, `--muted-foreground`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`).
- **Primary accent:** Clear winter sky blue (`--primary`: `oklch(0.5 0.134 242.749)` in light mode, `oklch(0.443 0.11 240.79)` in dark mode). Reserve primary filled buttons for clear forward actions (e.g., host links, primary filter confirmation); use `ghost` / `outline` for navigation and secondary controls.
- **Shape & radius:** Soft, approachable rounding rooted in `--radius: 0.625rem` (`rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-full` for avatars and pills).

### Event Category Tags (Notion-Synced Palette)

Event category chips inherit their color identity from Notion's `Categories` multi-select schema (`NOTION_CATEGORY_COLORS` in `packages/notion/src/contract.ts`).

- Style category chips **exclusively** via the `data-event-category-color` attribute (`default`, `gray`, `brown`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `red`), backed by CSS `light-dark()` tokens in `apps/web/app/globals.css`.
- Never hardcode Tailwind palette colors (`bg-blue-100`, `text-pink-700`, etc.) for categories or status badges.

---

## 3. Typography (Strict Two-Font System)

Loaded once in `apps/web/app/layout.tsx` via `next/font/google`:

- **Display, headings & prominent action labels:** `Outfit` (`--font-heading` / `font-heading`).
- **Body, event descriptions, dates, prices & UI chrome:** `Nunito Sans` (`--font-sans` / `font-sans`).

Do not add a third font family, decorative serif, or monospace code font (`font-mono`) in user-facing pages or components.

---

## 4. Component & Icon System (Strict shadcn/ui-First)

- **Never reinvent standard UI controls:** All interactive UI primitives (buttons, dialogs, inputs, selects, textareas, toggles, tabs, drawers, popovers, tooltips, badges, cards, separators, skeletons, empty states) **must** come from `shadcn/ui` (`base-maia` style on `@base-ui/react`) in `apps/web/components/ui/` or the configured `@reui` registry in `apps/web/components/reui/`.
- **Need a primitive that is not installed yet?** Install it through the pinned project CLI (`bun run shadcn -- add <component>`) instead of writing custom `<button>`, `<dialog>`, `<input>`, `<select>`, `<textarea>`, or custom modal/popover markup in `apps/web/app/**`.
- **Single UI kit:** Never add a competing component library (`@mui/*`, `@chakra-ui/*`, `antd`, `@mantine/*`, `@headlessui/*`, `daisyui`, etc.).
- **Icons:** Exclusively `@hugeicons/react` + `@hugeicons/core-free-icons`. Decorative icons inside labeled buttons/headings carry `aria-hidden="true"`.

---

## 5. What Does Not Belong Here

- SaaS landing-page clutter: hero carousels, blinking status dots, floating chat bubbles, newsletter modal walls blocking the calendar, or countdown timers.
- Hardcoded hex/RGB/Tailwind palette color overrides in React components (`bg-[#...]`, `text-slate-500`, `bg-red-100`).
- Mixing multiple icon libraries (`lucide-react`, `heroicons`, `react-icons`) or competing UI component kits (`@mui/*`, `antd`, `@chakra-ui/*`, `daisyui`).
- Hand-rolled raw HTML controls (`<button>`, `<dialog>`, `<input>`, `<select>`, `<textarea>`) in `apps/web/app/**` instead of `shadcn/ui` primitives from `@/components/ui/*`.
- Developer internals leaked to visitors (Notion UUIDs in visible labels, raw ISO strings, HTTP status codes, or `snake_case` field names).
- Unbounded horizontal overflow or multi-column dense dashboards on mobile viewports.
