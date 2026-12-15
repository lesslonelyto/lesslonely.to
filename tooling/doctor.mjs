import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")
const [major, minor] = process.versions.node.split(".").map(Number)

let issues = 0

function ok(message) {
  console.log(`[ok]   ${message}`)
}

function warn(message) {
  console.log(`[warn] ${message}`)
}

function fail(message) {
  issues += 1
  console.log(`[fail] ${message}`)
}

console.log("lesslonely.to environment check\n")

if (major > 22 || (major === 22 && minor >= 18)) {
  ok(
    `Node.js v${process.versions.node} (native TypeScript execution supported)`
  )
} else {
  fail(
    `Node.js v${process.versions.node} is too old. Install Node 22.18+ (recommended: 22.23.5 via mise).`
  )
}

if (existsSync(resolve(ROOT, "node_modules"))) {
  ok("Dependencies installed (node_modules present)")
} else {
  fail("Dependencies missing. Run: bun install")
}

if (existsSync(resolve(ROOT, "packages/db/generated/prisma/client.ts"))) {
  ok("Prisma client generated (packages/db/generated/prisma)")
} else {
  warn("Prisma client not generated yet. Run: bun run db:generate")
}

const envPath = resolve(ROOT, ".env.local")
if (!existsSync(envPath)) {
  warn(
    "No root .env.local found. Offline checks (bun run check:all) still work; for local dev/DB run: cp .env.example .env.local"
  )
} else {
  ok("Root .env.local found")
  const envContent = readFileSync(envPath, "utf8")
  const vars = Object.fromEntries(
    envContent
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const idx = line.indexOf("=")
        return [line.slice(0, idx).trim(), line.slice(idx + 1).trim()]
      })
  )

  if (!vars.DATABASE_URL) {
    warn(
      "DATABASE_URL is empty in .env.local (required for bun run dev and db:check)."
    )
  } else if (
    vars.DATABASE_URL.includes("127.0.0.1") ||
    vars.DATABASE_URL.includes("localhost")
  ) {
    ok("DATABASE_URL points to local PostgreSQL")
  } else {
    warn(
      "DATABASE_URL points to a remote database! Double-check you are not targeting Production before running migrations or notion:sync."
    )
  }

  if (vars.DIRECT_URL) {
    warn(
      "DIRECT_URL is set in .env.local. Leave DIRECT_URL empty for local Podman PostgreSQL so migrations never accidentally hit a remote database."
    )
  } else {
    ok("DIRECT_URL is unset locally (safe for local PostgreSQL)")
  }

  if (vars.NOTION_TOKEN) {
    ok(
      "NOTION_TOKEN is configured (notion:schema:check and notion:sync enabled)"
    )
  } else {
    warn(
      "NOTION_TOKEN is empty (optional for UI work; needed only for notion:schema:check and notion:sync)."
    )
  }
}

console.log("")
if (issues > 0) {
  console.log(
    `Found ${issues} blocking issue(s). Fix them and re-run: bun run doctor`
  )
  process.exitCode = 1
} else {
  console.log("Ready! Next commands:")
  console.log(
    "  bun run check:all   # Format, lint, Prisma validate, typecheck, and tests"
  )
  console.log("  bun run dev         # Start web app on http://localhost:3000")
}
