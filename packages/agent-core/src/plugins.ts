import { createRequire } from "node:module"
import { dirname, extname, resolve } from "node:path"
import type { AgentEngine } from "./engine.ts"
import type { SurfaceAdapter } from "./types.ts"

export type PluginConfigEntry = {
  /** Package name or relative/absolute file path exporting `plugin` (or default export) of type `EnginePlugin`. */
  readonly module: string
  readonly enabled?: boolean
  readonly config?: Record<string, unknown>
}

export type PluginWebhookHandler = (req: Request) => Promise<Response>

export type PluginSetupContext = {
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  readonly config: Record<string, unknown>
  readonly env: Readonly<Record<string, string | undefined>>
  /** Register an HTTP webhook route on the host server (rejects duplicate paths). */
  registerWebhook(path: string, handler: PluginWebhookHandler): void
  /** Register a periodic single-flight tick callback (overlapping ticks are skipped safely). */
  registerPoller(name: string, fn: () => Promise<void>): void
}

export type PluginHandle = {
  readonly active: boolean
  readonly reason?: string
  stop?(): Promise<void>
}

export interface EnginePlugin {
  readonly name: string
  setup(ctx: PluginSetupContext): Promise<PluginHandle | void>
}

export type LoadedPluginRuntime = {
  readonly loaded: readonly {
    readonly name: string
    readonly module: string
    readonly active: boolean
    readonly reason?: string
  }[]
  readonly webhooks: ReadonlyMap<string, PluginWebhookHandler>
  readonly pollers: readonly {
    readonly name: string
    readonly run: () => Promise<void>
  }[]
  stopAll(): Promise<void>
}

const RESERVED_HOST_WEBHOOKS = new Set(["/health", "/webhooks/waha"])

function isEnginePlugin(value: unknown): value is EnginePlugin {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as EnginePlugin).name === "string" &&
    typeof (value as EnginePlugin).setup === "function"
  )
}

function toBaseDir(resolveFrom?: string): string {
  if (!resolveFrom) return process.cwd()
  const ext = extname(resolveFrom)
  return ext ? dirname(resolveFrom) : resolveFrom
}

/**
 * Dynamically imports and initializes plugins declared in config:
 * - Resolves relative plugin paths from the config file's directory (`resolveFrom`).
 * - Rejects duplicate or reserved webhook paths loudly.
 * - Wraps every registered poller in a single-flight lock so slow polls never overlap.
 */
export async function loadPlugins(input: {
  readonly entries: readonly PluginConfigEntry[]
  readonly engine: AgentEngine
  readonly surface: SurfaceAdapter
  /** Config file path or directory to resolve relative paths and package specifiers from. */
  readonly resolveFrom?: string
  readonly env?: Readonly<Record<string, string | undefined>>
}): Promise<LoadedPluginRuntime> {
  const env = input.env ?? process.env
  const baseDir = toBaseDir(input.resolveFrom)
  const req = createRequire(resolve(baseDir, "package.json"))
  const webhooks = new Map<string, PluginWebhookHandler>()
  const pollerNames = new Set<string>()
  const pollers: Array<{
    readonly name: string
    readonly run: () => Promise<void>
  }> = []
  const stops: Array<{
    readonly name: string
    readonly stop: () => Promise<void>
  }> = []
  const loaded: Array<{
    readonly name: string
    readonly module: string
    readonly active: boolean
    readonly reason?: string
  }> = []

  for (const entry of input.entries) {
    if (entry.enabled === false) {
      loaded.push({
        name: entry.module,
        module: entry.module,
        active: false,
        reason: "disabled_in_config",
      })
      continue
    }

    const specifier =
      entry.module.startsWith(".") || entry.module.startsWith("/")
        ? resolve(baseDir, entry.module)
        : req.resolve(entry.module)
    const mod = (await import(specifier)) as Record<string, unknown>
    const candidate = mod.plugin ?? mod.default
    if (!isEnginePlugin(candidate)) {
      throw new Error(
        `Plugin module '${entry.module}' must export 'plugin' or default matching EnginePlugin.`
      )
    }

    const handle = await candidate.setup({
      engine: input.engine,
      surface: input.surface,
      config: entry.config ?? {},
      env,
      registerWebhook: (path, handler) => {
        if (RESERVED_HOST_WEBHOOKS.has(path)) {
          throw new Error(
            `Plugin '${candidate.name}' cannot register reserved host route '${path}'.`
          )
        }
        if (webhooks.has(path)) {
          throw new Error(
            `Duplicate webhook route '${path}' registered by plugin '${candidate.name}'.`
          )
        }
        webhooks.set(path, handler)
      },
      registerPoller: (name, fn) => {
        if (pollerNames.has(name)) {
          throw new Error(
            `Duplicate poller name '${name}' registered by plugin '${candidate.name}'.`
          )
        }
        pollerNames.add(name)
        let inFlight: Promise<void> | null = null
        pollers.push({
          name,
          run: () => {
            if (inFlight) return inFlight
            inFlight = fn().finally(() => {
              inFlight = null
            })
            return inFlight
          },
        })
      },
    })

    const active = handle ? handle.active : true
    if (handle?.stop) {
      const boundStop = () => handle.stop!()
      stops.push({ name: candidate.name, stop: boundStop })
    }
    loaded.push({
      name: candidate.name,
      module: entry.module,
      active,
      reason: handle?.reason,
    })
  }

  return {
    loaded,
    webhooks,
    pollers,
    stopAll: async () => {
      for (const item of [...stops].reverse()) {
        try {
          await item.stop()
        } catch (error) {
          console.error(
            `[plugin:${item.name}] stop failed:`,
            error instanceof Error ? error.message : String(error)
          )
        }
      }
    },
  }
}
