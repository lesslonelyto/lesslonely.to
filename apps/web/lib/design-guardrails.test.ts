import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import test from "node:test"
import { NOTION_CATEGORY_COLORS } from "@lesslonely/notion/contract"

/**
 * LessLonely design-system guardrails.
 *
 * Each test enforces a rule from docs/design/constraints.md (LL-DS-01..LL-DS-11).
 * A visual or system flaw caught once must fail here if it returns, so humans
 * and agents cannot silently deviate from the One Less Lonely Winter design language.
 *
 * `RATCHET` tracks any existing legacy exceptions with their exact allowed count.
 * Lower counts as files are cleaned up and delete entries at zero. Never raise a count.
 */

const WEB_ROOT = resolve(import.meta.dirname, "..")
const APP_DIR = join(WEB_ROOT, "app")
const COMPONENTS_DIR = join(WEB_ROOT, "components")
const GLOBALS_CSS_PATH = join(APP_DIR, "globals.css")

type SourceFile = {
  path: string
  relPath: string
  source: string
}

type Ratchet = Record<string, { allowed: number; reason: string }>

function collectFiles(dir: string): SourceFile[] {
  const results: SourceFile[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      results.push(...collectFiles(full))
      continue
    }
    if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue
    results.push({
      path: full,
      relPath: relative(WEB_ROOT, full).replaceAll("\\", "/"),
      source: readFileSync(full, "utf8"),
    })
  }
  return results
}

/** Strips block and line comments so rules can be explained inline without tripping scanners. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
}

function scanFiles(
  files: SourceFile[],
  pattern: RegExp,
  skip: (relPath: string) => boolean = () => false
): Record<string, string[]> {
  const findings: Record<string, string[]> = {}
  for (const file of files) {
    if (skip(file.relPath)) continue
    const matches = [...stripComments(file.source).matchAll(pattern)].map((m) =>
      m[0].trim().slice(0, 80)
    )
    if (matches.length > 0) findings[file.relPath] = matches
  }
  return findings
}

function assertRatchet(
  ruleId: string,
  counts: Record<string, string[]>,
  ratchet: Ratchet,
  remediation: string
) {
  const errors: string[] = []
  for (const [file, found] of Object.entries(counts)) {
    const allowed = ratchet[file]?.allowed ?? 0
    if (found.length > allowed) {
      errors.push(
        `${file}: ${found.length} violation(s), ${allowed} allowed:\n    ${found.slice(0, 8).join("\n    ")}`
      )
    }
  }
  for (const [file, entry] of Object.entries(ratchet)) {
    const current = counts[file]?.length ?? 0
    if (current < entry.allowed) {
      errors.push(
        `${file}: now has ${current} violation(s), ratchet allows ${entry.allowed} (${entry.reason}). Lower or remove the ratchet entry.`
      )
    }
  }
  if (errors.length > 0) {
    assert.fail(`${ruleId} failed:\n  ${errors.join("\n  ")}\n\n${remediation}`)
  }
}

const APP_FILES = collectFiles(APP_DIR)
const UI_FILES = [...APP_FILES, ...collectFiles(COMPONENTS_DIR)]
const GLOBALS_CSS = readFileSync(GLOBALS_CSS_PATH, "utf8")

test("LL-DS-01: no raw color literals or arbitrary color classes in TSX", () => {
  const rawColorPattern =
    /(?:(?:#[0-9a-fA-F]{3,8}\b)|(?:\b(?:rgba?|hsla?|oklch)\s*\()|(?:(?:bg|text|border|ring|fill|stroke)-\[(?:#|rgb|hsl|oklch)[^\]]+\]))/g
  const counts = scanFiles(UI_FILES, rawColorPattern)
  assertRatchet(
    "LL-DS-01",
    counts,
    {},
    "Move color values into semantic CSS custom properties in apps/web/app/globals.css and reference theme utilities."
  )
})

test("LL-DS-02: no off-theme Tailwind palette color utilities in TSX", () => {
  const paletteNames =
    "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose"
  const paletteClassPattern = new RegExp(
    `\\b(?:bg|text|border|ring|fill|stroke|from|via|to|decoration|outline)-(?:${paletteNames})-(?:50|100|200|300|400|500|600|700|800|900|950)(?:\\/\\d+)?\\b`,
    "g"
  )
  const counts = scanFiles(UI_FILES, paletteClassPattern)
  assertRatchet(
    "LL-DS-02",
    counts,
    {},
    "Use semantic theme tokens (bg-background, bg-card, text-foreground, text-muted-foreground, bg-primary, border-border, or data-event-category-color)."
  )
})

test("LL-DS-03: strict two-font system (Outfit + Nunito Sans only)", () => {
  const fontImportPattern = /from\s+["']next\/font\/[^"']+["']/g
  const fontFiles = scanFiles(
    UI_FILES,
    fontImportPattern,
    (relPath) => relPath === "app/layout.tsx"
  )
  assertRatchet(
    "LL-DS-03 (font imports)",
    fontFiles,
    {},
    "Only apps/web/app/layout.tsx may load fonts (Outfit + Nunito_Sans)."
  )

  const layout = readFileSync(join(APP_DIR, "layout.tsx"), "utf8")
  const googleImport = layout.match(
    /import\s*\{([^}]+)\}\s*from\s*["']next\/font\/google["']/
  )
  assert(
    googleImport,
    "apps/web/app/layout.tsx must import Outfit and Nunito_Sans from next/font/google."
  )
  const importedFonts = googleImport[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
  assert.deepEqual(
    importedFonts,
    ["Nunito_Sans", "Outfit"],
    "LL-DS-03: Only Outfit and Nunito_Sans are approved Google fonts."
  )

  const disallowedFontUtilities =
    /\b(?:font-mono|font-serif|font-\[[^\]]+\])\b/g
  const utilityCounts = scanFiles(UI_FILES, disallowedFontUtilities)
  assertRatchet(
    "LL-DS-03 (font utilities)",
    utilityCounts,
    {},
    "Use font-sans (Nunito Sans) or font-heading (Outfit) only."
  )
})

test("LL-DS-04: single icon system (@hugeicons/react only)", () => {
  const bannedIconsPattern =
    /from\s+["'](?:lucide-react|@heroicons\/[^"']+|react-icons(?:\/[^"']+)?|@radix-ui\/react-icons|@tabler\/icons-react)["']/g
  const counts = scanFiles(UI_FILES, bannedIconsPattern)
  assertRatchet(
    "LL-DS-04",
    counts,
    {},
    "Use @hugeicons/react with @hugeicons/core-free-icons instead of adding another icon package."
  )
})

test("LL-DS-05: no !important overrides or inline color/font style hacks", () => {
  const importantPattern = /!important/g
  const inlineStyleHackPattern =
    /style=\{\{[^}]*\b(?:color|background|backgroundColor|fontFamily)\s*:/g
  const importantCounts = scanFiles(UI_FILES, importantPattern)
  const inlineCounts = scanFiles(UI_FILES, inlineStyleHackPattern)

  assertRatchet(
    "LL-DS-05 (!important)",
    importantCounts,
    {},
    "Avoid !important overrides; fix component variants or semantic tokens instead."
  )
  assertRatchet(
    "LL-DS-05 (inline style)",
    inlineCounts,
    {},
    "Avoid inline color/background/fontFamily styles; use semantic Tailwind classes or CSS tokens."
  )
})

test("LL-DS-06: decorative video and animations honor reduced motion", () => {
  const missingReducedMotion: Record<string, string[]> = {}
  for (const file of APP_FILES) {
    const src = stripComments(file.source)
    const hasDecorativeMedia =
      /<video\b/.test(src) || /\banimate-(?:spin|ping|pulse|bounce)\b/.test(src)
    if (
      hasDecorativeMedia &&
      !/motion-reduce:|prefers-reduced-motion/.test(src)
    ) {
      missingReducedMotion[file.relPath] = [
        "decorative media/animation without motion-reduce",
      ]
    }
  }
  assertRatchet(
    "LL-DS-06",
    missingReducedMotion,
    {},
    "Pair decorative <video> and animate-* utilities with motion-reduce:hidden or prefers-reduced-motion media queries."
  )
})

test("LL-DS-07: Notion category colors stay in sync with globals.css", () => {
  const cssColors = new Set(
    [...GLOBALS_CSS.matchAll(/\[data-event-category-color="([^"]+)"\]/g)].map(
      (m) => m[1]
    )
  )
  const expectedNamedColors = NOTION_CATEGORY_COLORS.filter(
    (c) => c !== "default"
  )

  for (const color of expectedNamedColors) {
    assert(
      cssColors.has(color),
      `LL-DS-07: Notion category color "${color}" is in NOTION_CATEGORY_COLORS but missing [data-event-category-color="${color}"] in apps/web/app/globals.css.`
    )
  }

  const approvedSet = new Set<string>(expectedNamedColors)
  for (const cssColor of cssColors) {
    assert(
      approvedSet.has(cssColor),
      `LL-DS-07: apps/web/app/globals.css defines [data-event-category-color="${cssColor}"] which is not in NOTION_CATEGORY_COLORS (packages/notion/src/contract.ts).`
    )
  }
})

test("LL-DS-08: light (:root) and dark (.dark) define all required semantic tokens", () => {
  const rootBlock = GLOBALS_CSS.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1]
  const darkBlock = GLOBALS_CSS.match(/\.dark\s*\{([\s\S]*?)\n\}/)?.[1]
  assert(
    rootBlock,
    "apps/web/app/globals.css must declare a :root token block."
  )
  assert(
    darkBlock,
    "apps/web/app/globals.css must declare a .dark token block."
  )

  const requiredTokens = [
    "--background",
    "--foreground",
    "--card",
    "--card-foreground",
    "--popover",
    "--popover-foreground",
    "--primary",
    "--primary-foreground",
    "--secondary",
    "--secondary-foreground",
    "--muted",
    "--muted-foreground",
    "--accent",
    "--accent-foreground",
    "--destructive",
    "--border",
    "--input",
    "--ring",
  ]

  for (const token of requiredTokens) {
    const tokenPattern = new RegExp(`${token}\\s*:`)
    assert(
      tokenPattern.test(rootBlock),
      `LL-DS-08: :root in apps/web/app/globals.css is missing ${token}.`
    )
    assert(
      tokenPattern.test(darkBlock),
      `LL-DS-08: .dark in apps/web/app/globals.css is missing ${token}.`
    )
  }
})

test("LL-DS-09: Toronto timezone discipline (no raw Date toLocaleDate/TimeString or unzoned Intl.DateTimeFormat)", () => {
  const unsafeDateFormattingPattern =
    /(?:\.\s*toLocale(?:Date|Time)String\s*\(|new\s+Date\([^)]*\)\s*\.\s*toLocaleString\s*\(|new\s+Intl\.DateTimeFormat\s*\()/g
  const counts = scanFiles(APP_FILES, unsafeDateFormattingPattern)
  assertRatchet(
    "LL-DS-09",
    counts,
    {},
    "Use apps/web/lib/toronto.ts (torontoDateTime / torontoStartOfDay) so event times never depend on server UTC or host locale."
  )
})

test("LL-DS-10: single <h1> per page (owned by app/layout.tsx)", () => {
  const h1Pattern = /<h1\b/g
  const counts = scanFiles(
    APP_FILES,
    h1Pattern,
    (relPath) => relPath === "app/layout.tsx"
  )
  assertRatchet(
    "LL-DS-10",
    counts,
    {},
    "apps/web/app/layout.tsx renders the page <h1>. Route pages should use <h2> and below for headings."
  )
})

test("LL-DS-11: strict shadcn/ui-first primitives (no raw HTML controls in app/ or competing UI kits)", () => {
  const rawControlPattern = /<(?:button|dialog|input|select|textarea)\b/g
  const rawControls = scanFiles(APP_FILES, rawControlPattern)
  assertRatchet(
    "LL-DS-11 (raw HTML controls)",
    rawControls,
    {},
    "Use shadcn/ui components from @/components/ui/* (install missing primitives with `bun run shadcn -- add <component>`) instead of hand-rolling raw <button>, <dialog>, <input>, <select>, or <textarea> controls."
  )

  const bannedUiKits = [
    /^@mui\//,
    /^@chakra-ui\//,
    /^antd$/,
    /^@mantine\//,
    /^@headlessui\//,
    /^daisyui$/,
    /^flowbite/,
    /^react-bootstrap$/,
  ]

  for (const pkgPath of [
    join(WEB_ROOT, "package.json"),
    resolve(WEB_ROOT, "../../package.json"),
  ]) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]
    const forbidden = allDeps.filter((dep) =>
      bannedUiKits.some((pattern) => pattern.test(dep))
    )
    assert.deepEqual(
      forbidden,
      [],
      `LL-DS-11: ${relative(WEB_ROOT, pkgPath)} includes competing UI component kit(s): ${forbidden.join(", ")}. Stick to shadcn/ui (@base-ui/react) and @reui.`
    )
  }

  const shadcnConfig = JSON.parse(
    readFileSync(join(WEB_ROOT, "components.json"), "utf8")
  ) as { style?: string; iconLibrary?: string }
  assert.equal(
    shadcnConfig.style,
    "base-maia",
    "LL-DS-11: apps/web/components.json must preserve the canonical shadcn style (base-maia)."
  )
  assert.equal(
    shadcnConfig.iconLibrary,
    "hugeicons",
    "LL-DS-11: apps/web/components.json must preserve the canonical iconLibrary (hugeicons)."
  )
})
