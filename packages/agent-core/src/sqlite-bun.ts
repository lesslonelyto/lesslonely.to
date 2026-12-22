import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type {
  SqliteDatabase,
  SqliteExecutor,
  SqliteValue,
} from "@earendil-works/chord/sqlite"
import {
  SqliteStorage,
  type SqliteStorageOptions,
} from "@earendil-works/pi-durable/storage/sqlite"

const DEFAULT_BUSY_TIMEOUT_MS = 5_000
const DEFAULT_WAL_AUTO_CHECKPOINT_PAGES = 1_000
const STATEMENT_CACHE_LIMIT = 256

const ignore = () => {}

class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0

  run<T>(operation: () => T): Promise<T> {
    if (this.pending > 0) return this.enqueue(operation)
    try {
      return Promise.resolve(operation())
    } catch (error) {
      return Promise.reject(error)
    }
  }

  runAsync<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pending > 0) return this.enqueue(operation)
    this.pending += 1
    const { promise: barrier, resolve: releaseBarrier } =
      Promise.withResolvers<void>()
    this.tail = barrier
    let started: Promise<T>
    try {
      started = operation()
    } catch (error) {
      started = Promise.reject(error)
    }
    return started.finally(() => {
      this.pending -= 1
      releaseBarrier()
    })
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    this.pending += 1
    const settled = this.tail.then(operation).finally(() => {
      this.pending -= 1
    })
    this.tail = settled.then(ignore, ignore)
    return settled
  }
}

function toBindings(params: SqliteValue[]): SQLQueryBindings[] {
  return params as unknown as SQLQueryBindings[]
}

abstract class BaseBunSqliteExecutor implements SqliteExecutor {
  constructor(
    protected readonly db: Database,
    protected readonly statements: Map<string, Statement>
  ) {}

  protected abstract runOperation<T>(operation: () => T): Promise<T>

  exec(sql: string): Promise<void> {
    return this.runOperation(() => {
      this.db.exec(sql)
    })
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.runOperation(() => {
      this.statement(sql).run(...toBindings(params))
    })
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.runOperation(() => {
      const result = this.statement(sql).run(...toBindings(params))
      return Number(result.changes)
    })
  }

  get<Row extends object = Record<string, unknown>>(
    sql: string,
    ...params: SqliteValue[]
  ): Promise<Row | undefined> {
    return this.runOperation(() => {
      const row = this.statement(sql).get(...toBindings(params)) as
        Row | null | undefined
      return row ?? undefined
    })
  }

  all<Row extends object = Record<string, unknown>>(
    sql: string,
    ...params: SqliteValue[]
  ): Promise<Row[]> {
    return this.runOperation(
      () => this.statement(sql).all(...toBindings(params)) as Row[]
    )
  }

  protected statement(sql: string): Statement {
    let stmt = this.statements.get(sql)
    if (stmt !== undefined) {
      if (this.statements.size > STATEMENT_CACHE_LIMIT / 2) {
        this.statements.delete(sql)
        this.statements.set(sql, stmt)
      }
      return stmt
    }
    stmt = this.db.prepare(sql)
    this.statements.set(sql, stmt)
    if (this.statements.size > STATEMENT_CACHE_LIMIT) {
      const oldest = this.statements.keys().next().value
      if (oldest !== undefined) {
        this.statements.get(oldest)?.finalize()
        this.statements.delete(oldest)
      }
    }
    return stmt
  }
}

class BunSqliteTransaction extends BaseBunSqliteExecutor {
  constructor(
    db: Database,
    statements: Map<string, Statement>,
    private readonly scope: { active: boolean }
  ) {
    super(db, statements)
  }

  protected async runOperation<T>(operation: () => T): Promise<T> {
    if (!this.scope.active)
      throw new Error("SQLite transaction handle is no longer active")
    return operation()
  }
}

export type OpenBunSqliteOptions = {
  readonly mode?: "read-write" | "read-only"
  readonly busyTimeoutMs?: number
}

/**
 * `SqliteDatabase` adapter backed by Bun's built-in `bun:sqlite`, implementing
 * `@earendil-works/chord/sqlite` so `@earendil-works/pi-durable` runs natively on Bun
 * with WAL + `PRAGMA synchronous = FULL` durability.
 */
export class BunSqliteDatabase
  extends BaseBunSqliteExecutor
  implements SqliteDatabase
{
  private readonly access = new SerialQueue()
  private closed = false

  constructor(
    db: Database,
    private readonly mode: "read-write" | "read-only" = "read-write"
  ) {
    super(db, new Map())
  }

  protected runOperation<T>(operation: () => T): Promise<T> {
    return this.access.run(() => {
      if (this.closed) throw new Error("SQLite database is closed")
      return operation()
    })
  }

  transaction<T>(callback: (tx: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.access.runAsync(async () => {
      if (this.closed) throw new Error("SQLite database is closed")
      this.db.exec(this.mode === "read-only" ? "BEGIN" : "BEGIN IMMEDIATE")
      const scope = { active: true }
      try {
        const result = await callback(
          new BunSqliteTransaction(this.db, this.statements, scope)
        )
        scope.active = false
        this.db.exec("COMMIT")
        return result
      } catch (error) {
        scope.active = false
        try {
          this.db.exec("ROLLBACK")
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "SQLite transaction failed and rollback failed"
          )
        }
        throw error
      }
    })
  }

  close(): Promise<void> {
    return this.access.run(() => {
      if (this.closed) return
      this.closed = true
      for (const stmt of this.statements.values()) {
        try {
          stmt.finalize()
        } catch {
          // ignore finalize errors on close
        }
      }
      this.statements.clear()
      try {
        if (this.mode === "read-write") {
          this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
        }
      } finally {
        this.db.close()
      }
    })
  }
}

export async function openBunSqliteDatabase(
  path: string,
  options: OpenBunSqliteOptions = {}
): Promise<BunSqliteDatabase> {
  const mode = options.mode ?? "read-write"
  const isMemory = path === ":memory:"
  if (!isMemory && mode === "read-write") {
    await mkdir(dirname(path), { recursive: true })
  }
  const db = new Database(path, {
    readonly: mode === "read-only",
    create: mode === "read-write",
    strict: false,
  })
  try {
    const busyTimeout = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS
    db.exec(`PRAGMA busy_timeout = ${busyTimeout}`)
    db.exec("PRAGMA foreign_keys = ON")
    if (mode === "read-write" && !isMemory) {
      db.exec("PRAGMA journal_mode = WAL")
      db.exec("PRAGMA synchronous = FULL")
      db.exec(
        `PRAGMA wal_autocheckpoint = ${DEFAULT_WAL_AUTO_CHECKPOINT_PAGES}`
      )
      const journal = db.query("PRAGMA journal_mode").get() as {
        journal_mode?: string
      } | null
      const sync = db.query("PRAGMA synchronous").get() as {
        synchronous?: number
      } | null
      if (
        journal?.journal_mode?.toLowerCase() !== "wal" ||
        sync?.synchronous !== 2
      ) {
        throw new Error(
          `Expected SQLite WAL + synchronous=FULL, got journal=${journal?.journal_mode} sync=${sync?.synchronous}`
        )
      }
    }
    return new BunSqliteDatabase(db, mode)
  } catch (error) {
    db.close()
    throw error
  }
}

export async function openBunSqliteStorage(
  path: string,
  options: OpenBunSqliteOptions & SqliteStorageOptions = {}
): Promise<{ database: BunSqliteDatabase; storage: SqliteStorage }> {
  const database = await openBunSqliteDatabase(path, options)
  const storage = await SqliteStorage.open(database, { prefix: options.prefix })
  return { database, storage }
}
