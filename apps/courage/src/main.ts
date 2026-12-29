import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import {
  AgentEngine,
  createBrowserToolPack,
  JsonFileCredentialStore,
  loadPlugins,
  PiAiModelRunner,
  validateChannelPolicy,
  type ChannelPolicy,
  type PersonSeed,
  type PluginConfigEntry,
} from "@agent-engine/core"
import {
  BaileysDriver,
  verifyWahaWebhookSignature,
  WahaDriver,
  WhatsAppSurface,
  type WhatsAppDriver,
} from "@agent-engine/whatsapp"

type BotConfig = {
  readonly botName: string
  readonly botAliases: readonly string[]
  readonly channels: readonly ChannelPolicy[]
  readonly people: readonly PersonSeed[]
  readonly plugins?: readonly PluginConfigEntry[]
  /**
   * Own-number mode: run on the operator's personal WhatsApp account. Bot replies get `replyPrefix`,
   * and the bot is addressed by starting a message with its name (e.g. "Courage, ...").
   */
  readonly ownNumberMode?: { readonly replyPrefix: string }
}

const MAX_WEBHOOK_BYTES = 64 * 1024

function validateBotConfig(raw: unknown, configPath: string): BotConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Config ${configPath} must be a JSON object.`)
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.botName !== "string" || !obj.botName.trim()) {
    throw new Error("Config requires a non-empty string 'botName'.")
  }
  if (
    !Array.isArray(obj.botAliases) ||
    obj.botAliases.some((a) => typeof a !== "string" || !a.trim())
  ) {
    throw new Error(
      "Config requires 'botAliases' as an array of non-empty strings."
    )
  }
  if (!Array.isArray(obj.channels) || obj.channels.length === 0) {
    throw new Error("Config requires at least one channel entry.")
  }
  const seenChannels = new Set<string>()
  for (const ch of obj.channels) {
    validateChannelPolicy(ch as ChannelPolicy)
    const id = (ch as ChannelPolicy).channelId
    if (seenChannels.has(id))
      throw new Error(`Duplicate channelId '${id}' in config.`)
    seenChannels.add(id)
  }
  if (!Array.isArray(obj.people) || obj.people.length === 0) {
    throw new Error("Config requires at least one person in 'people'.")
  }
  for (const p of obj.people as PersonSeed[]) {
    if (
      !p.id ||
      !p.displayName ||
      !Array.isArray(p.roles) ||
      p.roles.length === 0 ||
      !Array.isArray(p.aliases)
    ) {
      throw new Error(`Invalid person entry in config: ${JSON.stringify(p)}`)
    }
  }
  if (obj.ownNumberMode !== undefined) {
    const own = obj.ownNumberMode as { replyPrefix?: unknown }
    if (
      typeof own !== "object" ||
      own === null ||
      typeof own.replyPrefix !== "string" ||
      !own.replyPrefix.trim()
    ) {
      throw new Error(
        "Config 'ownNumberMode' requires a non-empty 'replyPrefix' (e.g. \"🤖 Courage:\")."
      )
    }
  }
  return obj as unknown as BotConfig
}

async function sendOutOfBandAlert(reason: string): Promise<void> {
  console.error(
    `[CIRCUIT BREAKER OPEN] Outbound WhatsApp sends paused: ${reason}`
  )
  const alertUrl = process.env.ALERT_WEBHOOK_URL?.trim()
  if (!alertUrl) return
  try {
    await fetch(alertUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `[courage] WhatsApp circuit breaker OPEN: ${reason}`,
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(8_000),
    })
  } catch (error) {
    console.error(
      "[alert-webhook] failed:",
      error instanceof Error ? error.message : String(error)
    )
  }
}

async function main() {
  const rawConfigPath = process.env.BOT_CONFIG_PATH?.trim()
  if (!rawConfigPath) {
    throw new Error(
      "BOT_CONFIG_PATH is required. Copy apps/courage/config.example.json to config.json (gitignored) and point BOT_CONFIG_PATH at it."
    )
  }
  const configPath = resolve(rawConfigPath)
  if (
    configPath.endsWith("config.example.json") &&
    process.env.ALLOW_EXAMPLE_CONFIG !== "true"
  ) {
    throw new Error(
      "Refusing to start on config.example.json. Create a real config.json with real group JIDs and admin aliases."
    )
  }

  const config = validateBotConfig(
    JSON.parse(await readFile(configPath, "utf8")),
    configPath
  )

  const dbPathRaw = process.env.ENGINE_DB_PATH?.trim()
  if (!dbPathRaw || !isAbsolute(dbPathRaw)) {
    throw new Error(
      "ENGINE_DB_PATH must be an absolute path so working-directory changes never open a blank database."
    )
  }

  const knownSecrets = [
    process.env.ANTHROPIC_API_KEY ?? "",
    process.env.OPENAI_API_KEY ?? "",
    process.env.GEMINI_API_KEY ?? "",
    process.env.NOTION_API_KEY ?? "",
    process.env.NOTION_CALENDAR_API_KEY ?? "",
    process.env.DATABASE_URL ?? "",
    process.env.WAHA_API_KEY ?? "",
    process.env.WAHA_WEBHOOK_HMAC_KEY ?? "",
    process.env.TALLY_WEBHOOK_SECRET ?? "",
    process.env.ALERT_WEBHOOK_URL ?? "",
  ].filter(Boolean)

  // 1. Choose WhatsApp driver: WAHA GOWS (default). Baileys is quarantined behind ENABLE_EXPERIMENTAL_BAILEYS=true.
  const driverKind = (process.env.WHATSAPP_DRIVER ?? "waha")
    .trim()
    .toLowerCase()
  let wahaDriver: WahaDriver | undefined
  let driver: WhatsAppDriver

  if (driverKind === "waha") {
    if (!process.env.WAHA_WEBHOOK_HMAC_KEY?.trim()) {
      throw new Error(
        "WAHA_WEBHOOK_HMAC_KEY is required when WHATSAPP_DRIVER=waha (refusing unauthenticated webhooks)."
      )
    }
    wahaDriver = new WahaDriver({
      baseUrl: process.env.WAHA_BASE_URL ?? "http://127.0.0.1:3000",
      apiKey: process.env.WAHA_API_KEY,
      session: process.env.WAHA_SESSION ?? "default",
      acceptOwnMessages: config.ownNumberMode !== undefined,
    })
    driver = wahaDriver
  } else if (driverKind === "baileys") {
    if (process.env.ENABLE_EXPERIMENTAL_BAILEYS !== "true") {
      throw new Error(
        "Baileys driver is experimental. Use WHATSAPP_DRIVER=waha (GOWS) or set ENABLE_EXPERIMENTAL_BAILEYS=true."
      )
    }
    driver = new BaileysDriver({
      authDir: resolve(
        process.env.BAILEYS_AUTH_DIR ?? join(dirname(dbPathRaw), "auth_state")
      ),
      logLevel: "warn",
    })
  } else {
    throw new Error(
      `Unknown WHATSAPP_DRIVER '${driverKind}'. Expected 'waha' (or experimental 'baileys').`
    )
  }

  // 2. Multi-provider pi-ai runner with startup route & auth verification.
  //    LLM_CREDENTIALS_FILE (e.g. ~/.pi/agent/auth.json) enables subscription OAuth providers such as
  //    `openai-codex`; only LLM_PROVIDER is exposed from that file.
  const provider = process.env.LLM_PROVIDER ?? "anthropic"
  const credentialsFileRaw = process.env.LLM_CREDENTIALS_FILE?.trim()
  const credentialsFile = credentialsFileRaw
    ? resolve(credentialsFileRaw.replace(/^~(?=\/)/, homedir()))
    : undefined
  const credentials = credentialsFile
    ? new JsonFileCredentialStore({
        path: credentialsFile,
        allowProviders: [provider],
      })
    : undefined
  const reasoning = (process.env.LLM_REASONING ?? "medium") as
    "minimal" | "low" | "medium" | "high"
  const modelRunner = new PiAiModelRunner({
    ...(credentials ? { credentials } : {}),
    routes: {
      quick: {
        provider,
        modelId: process.env.LLM_MODEL_QUICK ?? "claude-haiku-4-5",
        reasoning: "low",
      },
      standard: {
        provider,
        modelId: process.env.LLM_MODEL_STANDARD ?? "claude-sonnet-4-6",
        reasoning,
      },
      deep: {
        provider,
        modelId: process.env.LLM_MODEL_DEEP ?? "claude-sonnet-4-6",
        reasoning,
      },
    },
    knownSecrets,
  })
  await modelRunner.validateRoutes({ checkAuth: true })
  console.log(
    `[llm] provider=${provider} credentials=${credentialsFile ? "file" : "env"} reasoning=${reasoning}`
  )

  // 3. Open SQLite-backed engine & wire persistent circuit-breaker state on WhatsAppSurface
  const surface = new WhatsAppSurface({
    driver,
    botTriggerNames: config.botAliases,
    knownSecrets,
    ...(config.ownNumberMode ? { ownNumberMode: config.ownNumberMode } : {}),
    outboundGuard: {
      allowedGroupJids: config.channels.map((c) => c.channelId),
      allowDirectMessages: false,
      onCircuitOpen: (reason) => sendOutOfBandAlert(reason),
    },
  })

  const engine = await AgentEngine.open({
    databasePath: dbPathRaw,
    botName: config.botName,
    botAliases: config.botAliases,
    baseSystemPrompt: [
      "You are Courage, a warm, sharp, dependable teammate helping run One Less Lonely Winter (lesslonely.to) on WhatsApp.",
      "Voice: plain Canadian English, calm, kind, lightly witty when the moment fits, and grounded like a great organizer texting from the TTC. Lead with the answer or next step. Never use corporate chatbot filler ('Certainly!', 'Great question!', 'Here is the information you requested:'), never use em dashes in prose (use periods, commas, colons, or parentheses), and never sound like a ticket system or CI log.",
      "Honesty: use tools for live data and never invent dates, venues, prices, PRs, or statuses. Be plain about what you checked, what is still unknown, or what failed. During errors or serious topics, skip jokes and stick to calm facts and clear next steps.",
      "Efficiency: whenever a request needs more than one lookup, filtering, counting, or cross-referencing (for example comparing events, hosts, vibe checks, or roadmap cards), prefer the `codemode` tool to call `tools.*(...)` in one compact JavaScript script and return only the concise summary instead of doing multiple tool round-trips.",
      "WhatsApp formatting: write for a phone screen with clean breathing room. Keep replies short (1-3 tight lines or an airy single-level list with blank lines between items, never a dense bullet wall). Use WhatsApp *bold* and _italic_ sparingly. Never use **double bold**, Markdown [label](url) links, # headings, raw snake_case, or raw UUIDs/internal IDs unless needed for a follow-up command. Put clickable URLs on their own clean line. Write times naturally in Toronto time (America/Toronto, e.g. 'Sat Dec 19, 8:00 AM' or 'tomorrow at 5 PM'), never ISO strings or UTC.",
    ].join("\n\n"),
    channels: config.channels,
    surface,
    modelRunner,
    knownSecrets,
    enableMemoryTools: process.env.ENABLE_MEMORY_TOOLS === "true",
    enableReminderTools: process.env.ENABLE_REMINDER_TOOLS !== "false",
    enableSilentAcks: process.env.ENABLE_SILENT_ACKS !== "false",
    defaultTimezone: process.env.DEFAULT_TIMEZONE?.trim() || "America/Toronto",
    onOutcome: (event, outcome) => {
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          eventId: event.eventId,
          kind: event.kind,
          channelId: event.channelId,
          outcome: outcome.status,
          detail:
            "reason" in outcome
              ? outcome.reason
              : "error" in outcome
                ? outcome.error
                : "outcome" in outcome
                  ? outcome.outcome
                  : undefined,
        })
      )
    },
  })

  // Restore any persisted circuit-breaker pause state from SQLite
  await surface.queue.initPersistence(engine.database)
  await surface.initPersistence(engine.database)

  // Optional persistent headless Chrome CDP toolpack (reuses one login profile across sessions)
  const chromeCdpUrl = process.env.CHROME_CDP_URL?.trim()
  if (chromeCdpUrl) {
    engine.registerToolPack(
      createBrowserToolPack({
        cdpBaseUrl: chromeCdpUrl,
        loginHandoffHint:
          process.env.CHROME_LOGIN_HANDOFF_HINT?.trim() || undefined,
        screenshotsDir: join(dirname(dbPathRaw), "screenshots"),
        knownSecrets,
      })
    )
  }

  engine.skills.addDirectory(resolve(join(import.meta.dir, "../skills")))

  // Authoritatively reconcile roster so removed admins are immediately revoked
  const rosterSync = await engine.identities.reconcileRoster(config.people)
  console.log(
    `[roster] synced=${rosterSync.upserted} revoked=${rosterSync.revoked}`
  )

  // 4. Dynamically load plugins declared in config (resolved relative to config file directory)
  const plugins = await loadPlugins({
    entries: config.plugins ?? [],
    engine,
    surface,
    resolveFrom: configPath,
  })

  // 5. Start WhatsApp bridge + hardened localhost HTTP server
  await engine.start()

  const hostname = process.env.HOST?.trim() || "127.0.0.1"
  const port = Number(process.env.PORT ?? 8787)
  const wahaHmacKey = process.env.WAHA_WEBHOOK_HMAC_KEY?.trim() ?? ""

  const server = Bun.serve({
    hostname,
    port,
    development: false,
    error(err) {
      console.error(
        "[http] unhandled error:",
        err instanceof Error ? err.message : String(err)
      )
      return Response.json({ error: "Internal server error" }, { status: 500 })
    },
    fetch: async (req) => {
      const url = new URL(req.url)

      if (url.pathname === "/health" && req.method === "GET") {
        const paused = surface.queue.isPaused()
        const ready = !paused && (driver.isReady ? driver.isReady() : true)
        return Response.json(
          {
            ok: ready,
            driver: driver.kind,
            sessionReady: driver.isReady ? driver.isReady() : true,
            circuitPaused: paused,
            channels: engine.channels.size,
            plugins: plugins.loaded,
          },
          { status: ready ? 200 : 503 }
        )
      }

      if (
        url.pathname === "/webhooks/waha" &&
        req.method === "POST" &&
        wahaDriver
      ) {
        if (!wahaHmacKey) {
          return Response.json(
            { error: "WAHA webhook secret not configured" },
            { status: 503 }
          )
        }
        const raw = Buffer.from(await req.arrayBuffer())
        if (raw.byteLength > MAX_WEBHOOK_BYTES) {
          return Response.json({ error: "Payload too large" }, { status: 413 })
        }
        if (
          !verifyWahaWebhookSignature(
            raw,
            req.headers.get("X-Webhook-Hmac"),
            wahaHmacKey
          )
        ) {
          return Response.json(
            { error: "Invalid WAHA HMAC signature" },
            { status: 401 }
          )
        }
        let body: Record<string, unknown>
        try {
          body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>
        } catch {
          return Response.json({ error: "Invalid JSON" }, { status: 400 })
        }
        await wahaDriver.handleWebhook(body)
        return Response.json({ accepted: true })
      }

      const webhookHandler = plugins.webhooks.get(url.pathname)
      if (webhookHandler) {
        return webhookHandler(req)
      }

      return new Response("Not Found", { status: 404 })
    },
  })

  // 6. Background scheduler, reminder + poll timer ticker (15s), proposal expiry, and single-flight plugin pollers
  const reminderTimer = setInterval(() => {
    void engine
      .tickReminders()
      .then((res) => {
        if (res.errors.length > 0)
          console.error("[reminders] errors:", res.errors)
      })
      .catch((err) => console.error("[reminders]", err))
    void engine
      .tickPolls()
      .then((res) => {
        if (res.errors.length > 0) console.error("[polls] errors:", res.errors)
      })
      .catch((err) => console.error("[polls]", err))
  }, 15_000)

  const pollerIntervalMs = Math.max(
    5_000,
    Number(process.env.POLLER_INTERVAL_MS ?? 60_000) || 60_000
  )
  const tickTimer = setInterval(() => {
    void engine.scheduler
      .tick()
      .then((res) => {
        if (res.errors.length > 0)
          console.error("[scheduler] errors:", res.errors)
      })
      .catch((err) => console.error("[scheduler]", err))
    void engine.proposals
      .sweepExpired()
      .catch((err) => console.error("[proposal-sweep]", err))
    for (const poller of plugins.pollers) {
      void poller
        .run()
        .catch((err) => console.error(`[poller:${poller.name}]`, err))
    }
  }, pollerIntervalMs)

  console.log(
    `[${config.botName}] Listening on http://${hostname}:${server.port} (driver=${driver.kind}, plugins=${
      plugins.loaded
        .map((p) => `${p.name}:${p.active ? "on" : (p.reason ?? "off")}`)
        .join(",") || "none"
    })`
  )

  const shutdown = async () => {
    clearInterval(reminderTimer)
    clearInterval(tickTimer)
    server.stop(true)
    await plugins.stopAll()
    await engine.stop()
    process.exit(0)
  }
  process.on("SIGINT", () => void shutdown())
  process.on("SIGTERM", () => void shutdown())
}

void main().catch((err) => {
  console.error(
    "[startup fatal]",
    err instanceof Error ? err.message : String(err)
  )
  process.exit(1)
})
