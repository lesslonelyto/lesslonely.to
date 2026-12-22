import type { SqliteDatabase } from "@earendil-works/chord/sqlite"
import { sanitizeDisplayName } from "./redaction.ts"
import type { PersonRecord, Role } from "./types.ts"

type PersonRow = {
  id: string
  display_name: string
  roles_json: string
  metadata_json: string | null
}

type AliasRow = {
  alias: string
  person_id: string
}

function normalizeAlias(raw: string): string {
  return raw.trim().toLowerCase()
}

export type PersonSeed = {
  readonly id: string
  readonly displayName: string
  readonly roles: readonly Role[]
  readonly aliases: readonly string[]
  readonly metadata?: Record<string, unknown>
}

/**
 * Multi-alias identity store:
 * - Resolves WhatsApp `@lid`, phone JIDs, or email aliases to one canonical `PersonRecord`.
 * - Never allows `linkAlias` to silently hijack an alias already owned by another person.
 * - `reconcileRoster()` transactionally revokes people/aliases removed from config on startup.
 */
export class IdentityStore {
  private constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    now: () => number = Date.now
  ): Promise<IdentityStore> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_people (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        roles_json TEXT NOT NULL,
        metadata_json TEXT,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS engine_person_aliases (
        alias TEXT PRIMARY KEY,
        person_id TEXT NOT NULL REFERENCES engine_people(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'config' CHECK (source IN ('config', 'observed')),
        linked_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_person_aliases_person ON engine_person_aliases(person_id);
    `)
    // Migration-safe check in case an existing DB lacked the `source` column
    const cols = await db.all<{ name: string }>(
      "PRAGMA table_info(engine_person_aliases)"
    )
    if (!cols.some((c) => c.name === "source")) {
      await db.exec(
        "ALTER TABLE engine_person_aliases ADD COLUMN source TEXT NOT NULL DEFAULT 'config'"
      )
    }
    return new IdentityStore(db, now)
  }

  /**
   * Authoritatively reconciles SQLite with the configured roster:
   * upserts configured people/aliases and deletes any person or config-sourced alias
   * that was removed from config (ensuring offboarding immediately revokes privileges).
   */
  async reconcileRoster(
    people: readonly PersonSeed[]
  ): Promise<{ readonly upserted: number; readonly revoked: number }> {
    const at = this.now()
    const keepIds = new Set(people.map((p) => p.id))

    return this.db.transaction(async (tx) => {
      const existingRows = await tx.all<{ id: string }>(
        "SELECT id FROM engine_people"
      )
      let revoked = 0
      for (const row of existingRows) {
        if (!keepIds.has(row.id)) {
          await tx.run("DELETE FROM engine_people WHERE id = ?", row.id)
          revoked += 1
        }
      }

      for (const person of people) {
        const dedupRoles = [...new Set(person.roles)]
        const dedupAliases = [
          ...new Set(person.aliases.map(normalizeAlias).filter(Boolean)),
        ]
        await tx.run(
          `INSERT INTO engine_people (id, display_name, roles_json, metadata_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             display_name = excluded.display_name,
             roles_json = excluded.roles_json,
             metadata_json = COALESCE(excluded.metadata_json, engine_people.metadata_json),
             updated_at = excluded.updated_at`,
          person.id,
          sanitizeDisplayName(person.displayName),
          JSON.stringify(dedupRoles),
          person.metadata ? JSON.stringify(person.metadata) : null,
          at
        )

        // Replace config-sourced aliases for this person while keeping verified observed LIDs
        await tx.run(
          "DELETE FROM engine_person_aliases WHERE person_id = ? AND source = 'config'",
          person.id
        )
        for (const alias of dedupAliases) {
          const owner = await tx.get<AliasRow>(
            "SELECT alias, person_id FROM engine_person_aliases WHERE alias = ?",
            alias
          )
          if (owner && owner.person_id !== person.id) {
            throw new Error(
              `Config alias collision: '${alias}' is assigned to both '${owner.person_id}' and '${person.id}'.`
            )
          }
          await tx.run(
            `INSERT INTO engine_person_aliases (alias, person_id, source, linked_at)
             VALUES (?, ?, 'config', ?)
             ON CONFLICT (alias) DO UPDATE SET source = 'config', linked_at = excluded.linked_at`,
            alias,
            person.id,
            at
          )
        }
      }

      return { upserted: people.length, revoked }
    })
  }

  async upsertPerson(input: PersonSeed): Promise<PersonRecord> {
    const at = this.now()
    const dedupRoles = [...new Set(input.roles)]
    const dedupAliases = [
      ...new Set(input.aliases.map(normalizeAlias).filter(Boolean)),
    ]
    await this.db.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO engine_people (id, display_name, roles_json, metadata_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           display_name = excluded.display_name,
           roles_json = excluded.roles_json,
           metadata_json = COALESCE(excluded.metadata_json, engine_people.metadata_json),
           updated_at = excluded.updated_at`,
        input.id,
        sanitizeDisplayName(input.displayName),
        JSON.stringify(dedupRoles),
        input.metadata ? JSON.stringify(input.metadata) : null,
        at
      )
      for (const alias of dedupAliases) {
        const owner = await tx.get<AliasRow>(
          "SELECT alias, person_id FROM engine_person_aliases WHERE alias = ?",
          alias
        )
        if (owner && owner.person_id !== input.id) {
          throw new Error(
            `Alias '${alias}' already belongs to '${owner.person_id}'.`
          )
        }
        await tx.run(
          `INSERT OR IGNORE INTO engine_person_aliases (alias, person_id, source, linked_at)
           VALUES (?, ?, 'config', ?)`,
          alias,
          input.id,
          at
        )
      }
    })
    return (await this.getById(input.id))!
  }

  async revokePerson(personId: string): Promise<boolean> {
    const changed = await this.db.runCounted(
      "DELETE FROM engine_people WHERE id = ?",
      personId
    )
    return changed > 0
  }

  /**
   * Links a newly observed alias (e.g. `@lid`) to a person ONLY if the alias is currently unclaimed.
   * Never overwrites an alias already belonging to a different person (prevents alias hijacking).
   */
  async linkAlias(
    personId: string,
    rawAlias: string,
    source: "config" | "observed" = "observed"
  ): Promise<{ readonly linked: boolean; readonly conflictOwnerId?: string }> {
    const alias = normalizeAlias(rawAlias)
    if (!alias) return { linked: false }
    const existing = await this.db.get<AliasRow>(
      "SELECT alias, person_id FROM engine_person_aliases WHERE alias = ?",
      alias
    )
    if (existing) {
      if (existing.person_id === personId) return { linked: true }
      return { linked: false, conflictOwnerId: existing.person_id }
    }
    const inserted = await this.db.runCounted(
      `INSERT OR IGNORE INTO engine_person_aliases (alias, person_id, source, linked_at)
       VALUES (?, ?, ?, ?)`,
      alias,
      personId,
      source,
      this.now()
    )
    return { linked: inserted > 0 }
  }

  async getById(id: string): Promise<PersonRecord | undefined> {
    const row = await this.db.get<PersonRow>(
      "SELECT * FROM engine_people WHERE id = ?",
      id
    )
    if (!row) return undefined
    const aliases = await this.db.all<AliasRow>(
      "SELECT alias, person_id FROM engine_person_aliases WHERE person_id = ? ORDER BY alias",
      id
    )
    return {
      id: row.id,
      displayName: row.display_name,
      roles: JSON.parse(row.roles_json) as Role[],
      aliases: aliases.map((a) => a.alias),
      metadata: row.metadata_json
        ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
        : undefined,
    }
  }

  /**
   * Resolves aliases to one canonical person.
   * - If conflicting aliases match *two different* registered people, refuses privilege escalation and returns guest.
   * - If exactly one registered person matches, safely links any unclaimed sibling aliases (e.g. `@lid` alongside phone JID).
   */
  async resolve(
    rawAliases: readonly string[],
    fallbackName?: string
  ): Promise<PersonRecord> {
    const aliases = [
      ...new Set(rawAliases.map(normalizeAlias).filter(Boolean)),
    ].sort()
    const matchedIds = new Set<string>()
    for (const alias of aliases) {
      const hit = await this.db.get<AliasRow>(
        "SELECT alias, person_id FROM engine_person_aliases WHERE alias = ?",
        alias
      )
      if (hit) matchedIds.add(hit.person_id)
    }

    if (matchedIds.size === 1) {
      const personId = [...matchedIds][0]!
      for (const alias of aliases) {
        await this.linkAlias(personId, alias, "observed")
      }
      return (await this.getById(personId))!
    }

    // Either unknown sender or conflicting alias pair -> never elevate privileges
    const guestKey = aliases[0] ?? "unknown"
    return {
      id: `guest:${guestKey}`,
      displayName: sanitizeDisplayName(fallbackName),
      roles: ["guest"],
      aliases,
    }
  }

  async listPeople(): Promise<PersonRecord[]> {
    const rows = await this.db.all<PersonRow>(
      "SELECT * FROM engine_people ORDER BY display_name"
    )
    const result: PersonRecord[] = []
    for (const row of rows) {
      const aliases = await this.db.all<AliasRow>(
        "SELECT alias, person_id FROM engine_person_aliases WHERE person_id = ? ORDER BY alias",
        row.id
      )
      result.push({
        id: row.id,
        displayName: row.display_name,
        roles: JSON.parse(row.roles_json) as Role[],
        aliases: aliases.map((a) => a.alias),
        metadata: row.metadata_json
          ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
          : undefined,
      })
    }
    return result
  }
}
