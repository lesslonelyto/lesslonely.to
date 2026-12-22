import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import type { ChannelMode } from "./types.ts"

export type SkillAudience = "all" | "public" | "ops"

export type SkillDocument = {
  readonly id: string
  readonly title: string
  readonly audience: SkillAudience
  readonly readWhen: string
  readonly content: string
}

type CacheEntry = { readonly mtimeMs: number; readonly doc: SkillDocument }

function parseAudience(raw: string): SkillAudience {
  const match = /^Audience:\s*(all|public|ops)\s*$/im.exec(raw)
  if (match) return match[1]!.toLowerCase() as SkillAudience
  // Safe default: if a skill mentions ops / admin / vibe-check, default to `ops` so it never leaks into public prompts
  if (
    /\b(?:ops|admin|vibe[- ]?check|kanban|pull request|staging)\b/i.test(
      raw.slice(0, 300)
    )
  ) {
    return "ops"
  }
  return "all"
}

/**
 * Audience-filtered Markdown skill loader with mtime caching:
 * - Skills declaring `Audience: ops` are NEVER loaded into public channel prompts.
 * - Cached by file mtime so edits take effect immediately without disk thrashing on every turn.
 */
export class SkillRegistry {
  private readonly dirs: string[] = []
  private readonly inlineSkills = new Map<string, SkillDocument>()
  private readonly fileCache = new Map<string, CacheEntry>()

  addDirectory(dirPath: string): void {
    this.dirs.push(dirPath)
  }

  registerInline(skill: SkillDocument): void {
    this.inlineSkills.set(skill.id, skill)
  }

  async loadForChannelMode(mode: ChannelMode): Promise<SkillDocument[]> {
    const all = await this.loadAll()
    const isOps = mode === "ops"
    return all.filter((skill) => {
      if (skill.audience === "all") return true
      if (skill.audience === "ops") return isOps
      return !isOps
    })
  }

  async loadAll(): Promise<SkillDocument[]> {
    const out = new Map<string, SkillDocument>(this.inlineSkills)
    for (const dir of this.dirs) {
      let entries: string[]
      try {
        entries = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort()
      } catch {
        continue
      }
      for (const file of entries) {
        const fullPath = join(dir, file)
        try {
          const info = await stat(fullPath)
          const cached = this.fileCache.get(fullPath)
          if (cached && cached.mtimeMs === info.mtimeMs) {
            out.set(cached.doc.id, cached.doc)
            continue
          }
          const raw = await readFile(fullPath, "utf8")
          const title =
            /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() ?? file.replace(/\.md$/, "")
          const readWhen =
            /^Read when:\s*(.+)$/im.exec(raw)?.[1]?.trim() ??
            "Always applicable."
          const audience = parseAudience(raw)
          const id = file.replace(/\.md$/, "")
          const doc: SkillDocument = {
            id,
            title,
            audience,
            readWhen,
            content: raw.trim(),
          }
          this.fileCache.set(fullPath, { mtimeMs: info.mtimeMs, doc })
          out.set(id, doc)
        } catch {
          // Ignore transient disappearance of a single skill file without crashing the turn
        }
      }
    }
    return [...out.values()]
  }
}
