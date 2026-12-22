import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AgentEngine,
  loadPlugins,
  type ModelRunner,
  type ModelTurnRequest,
} from "@agent-engine/core"
import {
  WhatsAppSurface,
  type WhatsAppDriver,
  type WhatsAppRawEvent,
} from "@agent-engine/whatsapp"
import {
  createLessLonelyToolPack,
  DEFAULT_FEATURE_REQUESTS_BOARD_ID,
  FeatureRequestsKanbanClient,
  formatTorontoTime,
  KanbanDispatchPoller,
  registerLessLonelyProposalHandlers,
} from "../src/index.ts"

class MockWaDriver implements WhatsAppDriver {
  readonly kind = "mock-wa"
  readonly sent: Array<{ chatJid: string; text: string }> = []
  failNextSend = false
  private handler?: (event: WhatsAppRawEvent) => Promise<void>
  private seq = 0

  getSelfJids() {
    return ["bot@lid"]
  }
  async start(onEvent: (event: WhatsAppRawEvent) => Promise<void>) {
    this.handler = onEvent
  }
  async stop() {}
  async emit(event: WhatsAppRawEvent) {
    await this.handler?.(event)
  }
  async sendText(input: { chatJid: string; text: string }) {
    if (this.failNextSend) {
      this.failNextSend = false
      throw new Error("Simulated WAHA timeout")
    }
    this.seq += 1
    this.sent.push(input)
    return { messageId: `wa_msg_${this.seq}` }
  }
  async sendReaction() {}
}

describe("@lesslonely/courage Feature Requests Kanban (Notion 2026-12-01)", () => {
  test("resolves database_id -> data_source_id, requires filter_properties, prevents overlapping polls, clears on exit, and enforces parent check", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ll-kanban-"))
    const dbPath = join(tmpDir, "kanban.db")

    const DATA_SOURCE_ID = "11111111-2222-3333-4444-555555555555"
    const createdPages: unknown[] = []
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    let cardStatus = "Ready for Bot"

    // Realistic Notion 2026-12-01 mock:
    // - GET /v1/databases/{dbId} returns { data_sources: [{ id }] } (NO properties!)
    // - POST /v1/data_sources/{dsId}/query returns ONLY title unless filter_properties includes status ID!
    const fakeFetch: typeof fetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = new URL(String(url))
      const path = u.pathname

      if (path === `/v1/data_sources/${DEFAULT_FEATURE_REQUESTS_BOARD_ID}`) {
        return new Response("Not a data source", { status: 404 })
      }
      if (path === `/v1/databases/${DEFAULT_FEATURE_REQUESTS_BOARD_ID}`) {
        return new Response(
          JSON.stringify({
            data_sources: [{ id: DATA_SOURCE_ID, name: "Feature Requests" }],
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (
        path === `/v1/data_sources/${DATA_SOURCE_ID}` &&
        init?.method === "GET"
      ) {
        return new Response(
          JSON.stringify({
            object: "data_source",
            id: DATA_SOURCE_ID,
            properties: {
              Feature: { id: "title", type: "title" },
              Stage: {
                id: "st1",
                type: "status",
                status: {
                  options: [
                    { name: "Triage" },
                    { name: "Ready for Bot" },
                    { name: "In Progress" },
                    { name: "In Review" },
                    { name: "Done" },
                  ],
                },
              },
              Notes: { id: "nt1", type: "rich_text" },
              "PR Link": { id: "pr1", type: "url" },
              "Preview URL": { id: "pv1", type: "url" },
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (
        path === `/v1/data_sources/${DATA_SOURCE_ID}/query` &&
        init?.method === "POST"
      ) {
        const filterProps = u.searchParams.getAll("filter_properties")
        const hasStatusProp = filterProps.includes("st1")
        const body = JSON.parse(String(init.body ?? "{}")) as {
          filter?: unknown
        }
        // Respect server-side status filter in mock
        const matchesFilter = !body.filter || cardStatus === "Ready for Bot"
        return new Response(
          JSON.stringify({
            results: matchesFilter
              ? [
                  {
                    object: "page",
                    id: "card-map-filter",
                    url: "https://www.notion.so/cardmapfilter",
                    is_archived: false,
                    in_trash: false,
                    last_edited_time: "2026-12-17T15:00:00.000Z",
                    properties: {
                      Feature: {
                        id: "title",
                        type: "title",
                        title: [{ plain_text: "Add This Weekend map chip" }],
                      },
                      ...(hasStatusProp
                        ? {
                            Stage: {
                              id: "st1",
                              type: "status",
                              status: { name: cardStatus },
                            },
                            Notes: {
                              id: "nt1",
                              type: "rich_text",
                              rich_text: [
                                { plain_text: "Match mobile ribbon" },
                              ],
                            },
                          }
                        : {}),
                    },
                  },
                ]
              : [],
            has_more: false,
            next_cursor: null,
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (path === "/v1/pages" && init?.method === "POST") {
        const body = JSON.parse(String(init.body))
        createdPages.push(body)
        return new Response(
          JSON.stringify({
            id: "card-new-1",
            url: "https://www.notion.so/cardnew1",
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (path === "/v1/pages/card-map-filter" && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            id: "card-map-filter",
            parent: { type: "data_source_id", data_source_id: DATA_SOURCE_ID },
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (path === "/v1/pages/foreign-page" && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            id: "foreign-page",
            parent: {
              type: "data_source_id",
              data_source_id: "99999999-9999-9999-9999-999999999999",
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (path.startsWith("/v1/pages/") && init?.method === "PATCH") {
        patchCalls.push({
          url: String(url),
          body: JSON.parse(String(init.body)) as Record<string, unknown>,
        })
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json" },
        })
      }
      return new Response("Not Found", { status: 404 })
    }) as typeof fetch

    const driver = new MockWaDriver()
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["bot"],
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: ["requests@g.us"],
      },
    })

    const runner: ModelRunner = {
      async runTurn(req: ModelTurnRequest) {
        const logTool = req.tools.find((t) => t.name === "log_feature_request")!
        const res = (await logTool.execute(
          {
            title: "Add dark mode switch",
            description: "Header toggle matching system theme",
          },
          req.context
        )) as { card: { url: string } }
        return {
          text: `Logged on Kanban: ${res.card.url}`,
          toolCallsMade: ["log_feature_request"],
        }
      },
    }

    try {
      const engine = await AgentEngine.open({
        databasePath: dbPath,
        surface,
        modelRunner: runner,
        channels: [
          {
            channelId: "requests@g.us",
            name: "site-requests",
            mode: "ops",
            allowedRoles: ["admin", "organizer"],
          },
        ],
      })

      await engine.identities.reconcileRoster([
        {
          id: "admin:jordan",
          displayName: "Jordan",
          roles: ["admin"],
          aliases: ["wa:lid:jordan@lid"],
        },
      ])

      const kanban = new FeatureRequestsKanbanClient({
        apiKey: "ntn_fake",
        boardId: DEFAULT_FEATURE_REQUESTS_BOARD_ID,
        fetchImpl: fakeFetch,
      })

      // 1. Resolves database_id -> data_source_id cleanly
      const schema = await kanban.inspectBoard()
      expect(schema.dataSourceId).toBe(DATA_SOURCE_ID)
      expect(schema.statusProperty?.id).toBe("st1")

      // 2. Rejects unknown status & foreign page writes
      await expect(
        kanban.createCard({ title: "Bad", status: "Invented Column" })
      ).rejects.toThrow(/Unknown Kanban status/)
      await expect(
        kanban.updateCard({ pageId: "foreign-page", status: "Done" })
      ).rejects.toThrow(/does not belong/)

      const deps = { engine, kanban, kanbanWriteMode: "create_only" as const }
      registerLessLonelyProposalHandlers(deps)
      engine.registerToolPack(createLessLonelyToolPack(deps))
      const poller = await KanbanDispatchPoller.open({
        engine,
        surface,
        kanban,
        opsChannelId: "requests@g.us",
        hasPrWorker: false,
      })

      await engine.start()

      // 3. Send failure during poll leaves ZERO orphan pending proposals
      driver.failNextSend = true
      await expect(poller.pollOnce()).rejects.toThrow("Simulated WAHA timeout")
      expect((await engine.proposals.listPending("requests@g.us")).length).toBe(
        0
      )

      // 4. Two concurrent pollOnce() calls share single-flight lock -> only ONE card sent!
      const [p1, p2] = await Promise.all([poller.pollOnce(), poller.pollOnce()])
      expect(p1.dispatched).toEqual(["card-map-filter"])
      expect(p2.dispatched).toEqual(["card-map-filter"]) // same in-flight promise
      expect(driver.sent.length).toBe(1)
      // Stage 1 truthful copy does NOT promise a PR branch
      expect(driver.sent[0]!.text).toContain("Stage 1")

      // 5. Jordan reacts 👍 -> Stage 1 records approval truthfully without patching In Progress
      await driver.emit({
        kind: "reaction",
        chatJid: "requests@g.us",
        messageId: "m-react-jordan",
        targetMessageId: "wa_msg_1",
        senderJids: ["jordan@lid"],
        emoji: "👍",
        timestamp: Date.now(),
      })
      expect(driver.sent.at(-1)!.text).toContain("Approved by Jordan")
      expect(patchCalls.length).toBe(0)

      // 6. Moving card out of trigger column clears dispatch row; moving back re-dispatches cleanly!
      cardStatus = "Triage"
      const cleared = await poller.pollOnce()
      expect(cleared.cleared).toBe(1)

      cardStatus = "Ready for Bot"
      const redispatched = await poller.pollOnce()
      expect(redispatched.dispatched).toEqual(["card-map-filter"])

      // 7. Toronto date-only formatting never shifts back to previous evening 7 PM
      expect(formatTorontoTime("2027-01-15")).toContain("Jan 15 (all day)")

      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("loadPlugins with only NOTION_API_KEY activates ONLY Kanban (no Tally, feeds, or public tools)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ll-plugin-"))
    const dbPath = join(tmpDir, "plugin.db")
    const driver = new MockWaDriver()
    const surface = new WhatsAppSurface({
      driver,
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: ["ops@g.us"],
      },
    })
    const runner: ModelRunner = {
      async runTurn() {
        return { text: "ok", toolCallsMade: [] }
      },
    }

    try {
      const engine = await AgentEngine.open({
        databasePath: dbPath,
        surface,
        modelRunner: runner,
        channels: [
          { channelId: "ops@g.us", mode: "ops", allowedRoles: ["admin"] },
        ],
      })

      // 1. Without credentials -> cleanly no-ops
      const inactive = await loadPlugins({
        entries: [{ module: "../src/index.ts", enabled: true }],
        engine,
        surface,
        resolveFrom: import.meta.dir,
        env: {},
      })
      expect(inactive.loaded[0]!.active).toBe(false)
      expect(engine.toolPacks.has("lesslonely")).toBe(false)

      // 2. With NOTION_API_KEY + explicit kanbanChannelId -> ONLY Kanban tools + poller (no Tally, no feeds, no search_events)
      const active = await loadPlugins({
        entries: [
          {
            module: "../src/index.ts",
            enabled: true,
            config: { kanbanEnabled: true, kanbanChannelId: "ops@g.us" },
          },
        ],
        engine,
        surface,
        resolveFrom: import.meta.dir,
        env: { NOTION_API_KEY: "ntn_demo_key" },
      })
      expect(active.loaded[0]!.active).toBe(true)
      const toolNames = engine.getAllTools().map((t) => t.name)
      // Default kanbanWriteMode is read_only: no tool can create or edit cards on the real board
      expect(toolNames).toContain("list_feature_requests")
      expect(toolNames).not.toContain("log_feature_request")
      expect(toolNames).not.toContain("update_feature_request_status")
      expect(toolNames).not.toContain("search_events")
      expect(toolNames).not.toContain("trigger_site_sync")
      expect(toolNames).not.toContain("propose_vibe_check_approval")
      expect(active.pollers.some((p) => p.name === "lesslonely:kanban")).toBe(
        true
      )
      expect(active.webhooks.has("/webhooks/tally")).toBe(false)

      await active.stopAll()
      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
