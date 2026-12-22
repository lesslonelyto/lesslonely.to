import type { SqliteDatabase } from "@earendil-works/chord/sqlite"

export type MemoryScope = "public" | "channel" | "user" | "ops_private"

export type MemoryRecord = {
  readonly id: number
  readonly scope: MemoryScope
  readonly channelId: string | null
  readonly ownerId: string | null
  readonly text: string
  readonly authorId: string
  readonly createdAt: number
  readonly forgottenAt: number | null
  readonly forgottenBy: string | null
}

export type ChannelInstructions = {
  readonly channelId: string
  readonly instructions: string
  readonly updatedBy: string
  readonly updatedAt: number
}

type MemoryRow = {
  id: number
  scope: MemoryScope
  channel_id: string | null
  owner_id: string | null
  text: string
  author_id: string
  created_at: number
  forgotten_at: number | null
  forgotten_by: string | null
}

type ChannelInstructionRow = {
  channel_id: string
  instructions: string
  updated_by: string
  updated_at: number
}

function toMemory(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    scope: row.scope,
    channelId: row.channel_id,
    ownerId: row.owner_id,
    text: row.text,
    authorId: row.author_id,
    createdAt: row.created_at,
    forgottenAt: row.forgotten_at,
    forgottenBy: row.forgotten_by,
  }
}

export const MEMORY_TEXT_LIMIT = 500
export const INSTRUCTIONS_LIMIT = 3_000

/**
 * Scoped SQLite memory store with hard privacy isolation:
 * - `ops_private` rows are partitioned by `channel_id` (so `#site-requests` and `#ops` do not leak into each other)
 *   and are ONLY queried when `includeOpsPrivate === true`.
 * - `forget()` soft-deletes a memory and records an audit entry.
 */
export class MemoryStore {
  private constructor(
    private readonly db: SqliteDatabase,
    private readonly now: () => number
  ) {}

  static async open(
    db: SqliteDatabase,
    now: () => number = Date.now
  ): Promise<MemoryStore> {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS engine_memories (
        id INTEGER PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('public', 'channel', 'user', 'ops_private')),
        channel_id TEXT,
        owner_id TEXT,
        text TEXT NOT NULL,
        author_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        forgotten_at INTEGER,
        forgotten_by TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS engine_memories_scope ON engine_memories(scope, channel_id, owner_id, forgotten_at);

      CREATE TABLE IF NOT EXISTS engine_channel_instructions (
        channel_id TEXT PRIMARY KEY,
        instructions TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS engine_memory_audit (
        id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        scope TEXT,
        channel_id TEXT,
        memory_id INTEGER
      ) STRICT;
    `)
    return new MemoryStore(db, now)
  }

  async add(input: {
    readonly scope: MemoryScope
    readonly text: string
    readonly authorId: string
    readonly channelId?: string | null
    readonly ownerId?: string | null
  }): Promise<MemoryRecord> {
    const trimmed = input.text.trim()
    if (!trimmed) throw new Error("Memory text cannot be empty.")
    if (trimmed.length > MEMORY_TEXT_LIMIT) {
      throw new Error(`Memory text exceeds ${MEMORY_TEXT_LIMIT} characters.`)
    }
    if (
      (input.scope === "channel" || input.scope === "ops_private") &&
      !input.channelId
    ) {
      throw new Error(`${input.scope} memory requires channelId.`)
    }
    if (input.scope === "user" && !input.ownerId) {
      throw new Error("User-scoped memory requires ownerId.")
    }

    const at = this.now()
    const row = await this.db.transaction(async (tx) => {
      const inserted = await tx.get<MemoryRow>(
        `INSERT INTO engine_memories (scope, channel_id, owner_id, text, author_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         RETURNING *`,
        input.scope,
        input.channelId ?? null,
        input.ownerId ?? null,
        trimmed,
        input.authorId,
        at
      )
      if (!inserted) throw new Error("Failed to insert memory.")
      await tx.run(
        `INSERT INTO engine_memory_audit (at, actor_id, action, scope, channel_id, memory_id)
         VALUES (?, ?, 'saved', ?, ?, ?)`,
        at,
        input.authorId,
        input.scope,
        input.channelId ?? null,
        inserted.id
      )
      return inserted
    })
    return toMemory(row)
  }

  async forget(memoryId: number, actorId: string): Promise<boolean> {
    const at = this.now()
    return this.db.transaction(async (tx) => {
      const changed = await tx.runCounted(
        "UPDATE engine_memories SET forgotten_at = ?, forgotten_by = ? WHERE id = ? AND forgotten_at IS NULL",
        at,
        actorId,
        memoryId
      )
      if (changed > 0) {
        await tx.run(
          "INSERT INTO engine_memory_audit (at, actor_id, action, memory_id) VALUES (?, ?, 'forgotten', ?)",
          at,
          actorId,
          memoryId
        )
      }
      return changed > 0
    })
  }

  async setChannelInstructions(
    channelId: string,
    instructions: string,
    actorId: string
  ): Promise<ChannelInstructions> {
    const trimmed = instructions.trim()
    if (trimmed.length > INSTRUCTIONS_LIMIT) {
      throw new Error(
        `Channel instructions exceed ${INSTRUCTIONS_LIMIT} characters.`
      )
    }
    const at = this.now()
    await this.db.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO engine_channel_instructions (channel_id, instructions, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (channel_id) DO UPDATE SET
           instructions = excluded.instructions,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
        channelId,
        trimmed,
        actorId,
        at
      )
      await tx.run(
        "INSERT INTO engine_memory_audit (at, actor_id, action, scope, channel_id) VALUES (?, ?, 'instructions', 'channel', ?)",
        at,
        actorId,
        channelId
      )
    })
    return {
      channelId,
      instructions: trimmed,
      updatedBy: actorId,
      updatedAt: at,
    }
  }

  async getChannelInstructions(
    channelId: string
  ): Promise<ChannelInstructions | undefined> {
    const row = await this.db.get<ChannelInstructionRow>(
      "SELECT * FROM engine_channel_instructions WHERE channel_id = ?",
      channelId
    )
    if (!row) return undefined
    return {
      channelId: row.channel_id,
      instructions: row.instructions,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
    }
  }

  /**
   * Hard privacy boundary:
   * - `ops_private` rows are ONLY queried when `includeOpsPrivate === true`, AND filtered strictly to `channel_id`.
   */
  async getContextMemories(input: {
    readonly channelId: string
    readonly ownerId: string
    readonly includeOpsPrivate: boolean
    readonly limitPerScope?: number
  }): Promise<{
    readonly public: MemoryRecord[]
    readonly channel: MemoryRecord[]
    readonly user: MemoryRecord[]
    readonly opsPrivate: MemoryRecord[]
  }> {
    const limit = input.limitPerScope ?? 25
    const [pubRows, chRows, userRows] = await Promise.all([
      this.db.all<MemoryRow>(
        "SELECT * FROM engine_memories WHERE scope = 'public' AND forgotten_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?",
        limit
      ),
      this.db.all<MemoryRow>(
        "SELECT * FROM engine_memories WHERE scope = 'channel' AND channel_id = ? AND forgotten_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?",
        input.channelId,
        limit
      ),
      this.db.all<MemoryRow>(
        "SELECT * FROM engine_memories WHERE scope = 'user' AND owner_id = ? AND forgotten_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?",
        input.ownerId,
        limit
      ),
    ])

    const opsRows = input.includeOpsPrivate
      ? await this.db.all<MemoryRow>(
          "SELECT * FROM engine_memories WHERE scope = 'ops_private' AND channel_id = ? AND forgotten_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?",
          input.channelId,
          limit
        )
      : []

    return {
      public: pubRows.map(toMemory),
      channel: chRows.map(toMemory),
      user: userRows.map(toMemory),
      opsPrivate: opsRows.map(toMemory),
    }
  }
}
