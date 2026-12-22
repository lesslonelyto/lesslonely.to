import { chmod, readFile, rename, writeFile } from "node:fs/promises"
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai"

export type JsonFileCredentialStoreOptions = {
  /** Path to a pi-style `auth.json` (`{ "<providerId>": { type: "oauth" | "api_key", ... } }`). */
  readonly path: string
  /** Least privilege: only these provider IDs are readable/writable. Everything else in the file is invisible. */
  readonly allowProviders: readonly string[]
}

/**
 * Credential store backed by a pi-style `auth.json` file (e.g. `~/.pi/agent/auth.json`).
 *
 * - Exposes ONLY allowlisted providers; other entries are never read into memory beyond parsing.
 * - Writes (OAuth refresh) re-read the file right before writing and replace only the one provider
 *   entry, then atomically rename a 0600 temp file, so other tools sharing the file keep their entries
 *   and see rotated refresh tokens.
 * - Refuses `delete` so the engine can never wipe a shared credential.
 */
export class JsonFileCredentialStore implements CredentialStore {
  private readonly path: string
  private readonly allow: ReadonlySet<string>
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(options: JsonFileCredentialStoreOptions) {
    this.path = options.path
    this.allow = new Set(options.allowProviders)
  }

  private async readAll(): Promise<Record<string, unknown>> {
    const raw = await readFile(this.path, "utf8")
    const parsed = JSON.parse(raw) as unknown
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error(`Credential file ${this.path} is not a JSON object.`)
    }
    return parsed as Record<string, unknown>
  }

  private static asCredential(value: unknown): Credential | undefined {
    if (typeof value !== "object" || value === null) return undefined
    const type = (value as { type?: unknown }).type
    return type === "oauth" || type === "api_key"
      ? (value as Credential)
      : undefined
  }

  async read(
    providerId: string,
    _options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    if (!this.allow.has(providerId)) return undefined
    return JsonFileCredentialStore.asCredential(
      (await this.readAll())[providerId]
    )
  }

  async list(
    _options?: AuthOperationOptions
  ): Promise<readonly CredentialInfo[]> {
    const all = await this.readAll()
    const out: CredentialInfo[] = []
    for (const providerId of this.allow) {
      const cred = JsonFileCredentialStore.asCredential(all[providerId])
      if (cred) out.push({ providerId, type: cred.type })
    }
    return out
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    _options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    if (!this.allow.has(providerId)) {
      throw new Error(
        `Provider '${providerId}' is not allowlisted for ${this.path}.`
      )
    }
    const previous = this.chains.get(providerId) ?? Promise.resolve()
    const task = previous
      .catch(() => {})
      .then(async () => {
        const current = JsonFileCredentialStore.asCredential(
          (await this.readAll())[providerId]
        )
        const next = await fn(current)
        if (next === undefined) return current
        // Re-read immediately before writing so concurrent edits to other providers are preserved.
        const latest = await this.readAll()
        latest[providerId] = next
        const tmp = `${this.path}.${process.pid}.tmp`
        await writeFile(tmp, `${JSON.stringify(latest, null, 2)}\n`, {
          mode: 0o600,
        })
        await chmod(tmp, 0o600)
        await rename(tmp, this.path)
        return next
      })
    this.chains.set(providerId, task)
    return task
  }

  async delete(
    providerId: string,
    _options?: AuthOperationOptions
  ): Promise<void> {
    throw new Error(
      `Refusing to delete '${providerId}' from shared credential file ${this.path}.`
    )
  }
}
