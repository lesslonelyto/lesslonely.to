/**
 * Works out which workspaces a change touches, so CI and Vercel only check and
 * build those. A workspace is affected when its own files change or when any
 * workspace it depends on is affected. Anything unclear counts as "everything".
 *
 *   node tooling/affected.mjs --base <sha>
 *       Prints the affected workspaces (and writes them to $GITHUB_OUTPUT).
 *   node tooling/affected.mjs --base <sha> --skip-unless <workspace>
 *       Vercel ignoreCommand: exits 0 to skip the build, 1 to build.
 *
 * Uses only Node built-ins because it runs before dependencies are installed.
 */
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

const ROOT = resolve(import.meta.dirname, "..")

// Files outside the workspaces that cannot change what a workspace builds.
// Formatting, lint and the tooling tests always run on the whole repository.
const NO_WORKSPACE = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^\.github\/(?!workflows\/ci\.yml$)/,
  /^\.husky\//,
  /^tooling\/(doctor\.mjs|postgres\.sh)$/,
  /^(\.prettierrc|\.prettierignore|\.lintstagedrc\.json|\.gitignore|\.env\.example|eslint\.config\.mjs)$/,
]

/** Reads every workspace and the other workspaces it depends on. */
export function readWorkspaces(root = ROOT) {
  const { workspaces } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8")
  )
  const found = workspaces.flatMap((pattern) => {
    const parent = pattern.replace(/\/\*$/, "")
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
      .filter((dir) => existsSync(join(root, dir, "package.json")))
      .map((dir) => ({
        dir,
        manifest: JSON.parse(
          readFileSync(join(root, dir, "package.json"), "utf8")
        ),
      }))
  })
  const names = new Set(found.map(({ manifest }) => manifest.name))
  return found.map(({ dir, manifest }) => ({
    dir,
    name: manifest.name,
    scripts: Object.keys(manifest.scripts ?? {}),
    dependsOn: Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    }).filter((name) => names.has(name)),
  }))
}

/** Names of the workspaces affected by the changed files. */
export function affectedWorkspaces(changedFiles, workspaces) {
  const everything = workspaces.map(({ name }) => name).sort()
  if (changedFiles === null) return everything
  const affected = new Set()
  for (const file of changedFiles) {
    const owner = workspaces.find(({ dir }) => file.startsWith(`${dir}/`))
    if (owner) affected.add(owner.name)
    else if (!NO_WORKSPACE.some((pattern) => pattern.test(file))) {
      return everything
    }
  }
  let size
  do {
    size = affected.size
    for (const { name, dependsOn } of workspaces) {
      if (dependsOn.some((dependency) => affected.has(dependency))) {
        affected.add(name)
      }
    }
  } while (affected.size > size)
  return [...affected].sort()
}

/** Files changed since the base commit, or null when that cannot be known. */
export function changedSince(base, root = ROOT) {
  if (!base || /^0+$/.test(base)) return null
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
  try {
    const commit = git("rev-parse", "--verify", `${base}^{commit}`).trim()
    // Same commit again, such as a redeploy after changing a setting.
    if (commit === git("rev-parse", "HEAD").trim()) return null
    // --no-renames lists both sides of a move, so both workspaces count.
    return git("diff", "--name-only", "--no-renames", "-z", commit, "HEAD")
      .split("\0")
      .filter(Boolean)
  } catch {
    return null
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      "skip-unless": { type: "string" },
    },
  })
  const workspaces = readWorkspaces()
  const affected = affectedWorkspaces(changedSince(values.base), workspaces)
  const target = values["skip-unless"]
  console.log(`Affected workspaces: ${affected.join(", ") || "none"}`)
  if (target) {
    const known = workspaces.some(({ name }) => name === target)
    const build = !known || affected.includes(target)
    console.log(`${target}: ${build ? "build" : "skip"}`)
    process.exitCode = build ? 1 : 0
  } else if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `workspaces=${affected.join(" ")}\nweb=${affected.includes("@lesslonely/web")}\n`
    )
  }
}
