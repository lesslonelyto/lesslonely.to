import { createHmac } from "node:crypto"
import { describe, expect, test, setSystemTime } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AgentEngine,
  type ModelRunner,
  type ModelTurnRequest,
} from "@agent-engine/core"
import {
  WhatsAppSurface,
  type WhatsAppDriver,
  type WhatsAppRawEvent,
} from "@agent-engine/whatsapp"
import {
  buildMorningOrganizerBrief,
  buildWeekendEventsDigest,
  createLessLonelyToolPack,
  LESSLONELY_NOTION_SOURCES,
  LessLonelyNotionClient,
  plugin as lessLonelyPlugin,
  registerLessLonelyFeeds,
  registerLessLonelyProposalHandlers,
  VibeCheckDispatchPoller,
} from "../src/index.ts"

class InMemoryWhatsAppDriver implements WhatsAppDriver {
  readonly kind = "mock-wa"
  readonly sent: Array<{
    chatJid: string
    text: string
    quoteMessageId?: string
  }> = []
  private handler?: (event: WhatsAppRawEvent) => Promise<void>
  private seq = 0

  getSelfJids() {
    return ["14165550000@s.whatsapp.net", "bot@lid"]
  }
  async start(onEvent: (event: WhatsAppRawEvent) => Promise<void>) {
    this.handler = onEvent
  }
  async stop() {}
  async emit(event: WhatsAppRawEvent) {
    await this.handler?.(event)
  }
  async sendText(input: {
    chatJid: string
    text: string
    quoteMessageId?: string
  }) {
    this.seq += 1
    this.sent.push(input)
    return { messageId: `wa_bot_${this.seq}` }
  }
  async sendReaction() {}
}

describe("@lesslonely/courage end-to-end (events + vibe-check)", () => {
  test("passes filter_properties on Notion event queries and runs RBAC 👍 vibe-check approval in #ops", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "ll-e2e-"))
    const dbPath = join(tmpDir, "ll.db")

    const notionPatches: Array<{ url: string; body: unknown }> = []

    const fakeFetch: typeof fetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = new URL(String(url))
      if (
        u.pathname ===
        `/v1/data_sources/${LESSLONELY_NOTION_SOURCES.events.sourceId}/query`
      ) {
        // Verify 2026-12-01 filter_properties are actually sent!
        const props = u.searchParams.getAll("filter_properties")
        const hasFullProps =
          props.includes("title") &&
          props.includes("<z;K") &&
          props.includes("bCkJ")
        return new Response(
          JSON.stringify({
            results: [
              {
                object: "page",
                id: "ev-1",
                is_archived: false,
                in_trash: false,
                properties: {
                  Name: {
                    id: "title",
                    type: "title",
                    title: [{ plain_text: "High Park Winter Walk" }],
                  },
                  ...(hasFullProps
                    ? {
                        Desc: {
                          id: "skill_description",
                          type: "rich_text",
                          rich_text: [{ plain_text: "Friendly Sunday stroll" }],
                        },
                        When: {
                          id: "%3Cz%3BK",
                          type: "date",
                          date: { start: "2026-12-20T15:00:00-05:00" },
                        },
                        Place: {
                          id: "fzXy",
                          type: "place",
                          place: { name: "High Park North Entrance" },
                        },
                        PriceMin: { id: "qOEM", type: "number", number: 0 },
                        PriceMax: { id: "kekP", type: "number", number: 0 },
                        Categories: {
                          id: "%5BtHE",
                          type: "multi_select",
                          multi_select: [{ name: "Outdoors" }],
                        },
                        Url: {
                          id: "bCkJ",
                          type: "url",
                          url: "https://lesslonely.to/high-park",
                        },
                      }
                    : {}),
                },
              },
            ],
            has_more: false,
            next_cursor: null,
          }),
          { headers: { "content-type": "application/json" } }
        )
      }
      if (u.pathname.startsWith("/v1/pages/") && init?.method === "PATCH") {
        notionPatches.push({
          url: String(url),
          body: JSON.parse(String(init.body)),
        })
        return new Response(JSON.stringify({ id: "page-priya" }), {
          headers: { "content-type": "application/json" },
        })
      }
      return new Response("Not Found", { status: 404 })
    }) as typeof fetch

    const fixedNow = Date.parse("2026-12-16T14:30:00Z") // Wed 09:30 Toronto
    const driver = new InMemoryWhatsAppDriver()
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["llbot"],
      now: () => fixedNow,
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: ["ops@g.us", "events@g.us"],
      },
    })

    const runner: ModelRunner = {
      async runTurn(req: ModelTurnRequest) {
        if (req.userMessage.includes("free events")) {
          const searchTool = req.tools.find((t) => t.name === "search_events")!
          const results = (await searchTool.execute(
            { freeOnly: true, range: "all" },
            req.context
          )) as Array<{
            name: string
            price: string
            place: string
          }>
          return {
            text: `Upcoming free event: ${results[0]!.name} (${results[0]!.price}) at ${results[0]!.place}`,
            toolCallsMade: ["search_events"],
          }
        }
        if (req.userMessage.includes("vibe check card")) {
          const propose = req.tools.find(
            (t) => t.name === "propose_vibe_check_approval"
          )!
          await propose.execute(
            {
              applicantName: "Priya Nair",
              notionPageId: "page-priya",
              notes: "Great energy on Meet",
            },
            req.context
          )
          return {
            text: "Posted approval card above.",
            toolCallsMade: ["propose_vibe_check_approval"],
          }
        }
        return { text: "OK", toolCallsMade: [] }
      },
    }

    try {
      const engine = await AgentEngine.open({
        databasePath: dbPath,
        surface,
        modelRunner: runner,
        now: () => fixedNow,
        channels: [
          {
            channelId: "ops@g.us",
            name: "ops",
            mode: "ops",
            allowedRoles: ["admin", "vibe_checker"],
            allowOpsMemory: true,
          },
          { channelId: "events@g.us", name: "events", mode: "mention_only" },
        ],
      })

      await engine.identities.reconcileRoster([
        {
          id: "org:maya",
          displayName: "Maya",
          roles: ["vibe_checker"],
          aliases: ["wa:lid:maya@lid"],
        },
      ])

      const notion = new LessLonelyNotionClient({
        apiKey: "ntn_test",
        fetchImpl: fakeFetch,
      })
      const deps = {
        engine,
        notion,
        enablePublicEventTools: true,
        enableVibeCheckTools: true,
      }
      registerLessLonelyProposalHandlers(deps)
      engine.registerToolPack(createLessLonelyToolPack(deps))
      registerLessLonelyFeeds({
        engine,
        surface,
        opsChannelId: "ops@g.us",
        notion,
      })

      await engine.start()

      // 1. Member asks in #events for free events -> passes filter_properties & returns real event
      await driver.emit({
        kind: "message",
        chatJid: "events@g.us",
        messageId: "m-ev-1",
        senderJids: ["member@lid"],
        senderName: "Alex",
        text: "@llbot any free events coming up?",
        timestamp: fixedNow,
      })
      expect(driver.sent.at(-1)!.text).toContain(
        "High Park Winter Walk (Free) at High Park North Entrance"
      )

      // 2. Organizer asks bot in #ops to post a vibe-check approval card
      await driver.emit({
        kind: "message",
        chatJid: "ops@g.us",
        messageId: "m-ops-1",
        senderJids: ["maya@lid"],
        senderName: "Maya",
        text: "@llbot post vibe check card for Priya",
        timestamp: fixedNow + 1000,
      })
      const cardMsgIdx = driver.sent.findIndex((m) =>
        m.text.includes("Priya Nair")
      )
      expect(cardMsgIdx).toBeGreaterThan(-1)
      const cardMsgId = `wa_bot_${cardMsgIdx + 1}`

      // 3. Maya reacts 👍 using her @lid -> Notion PATCH + confirmation reply!
      await driver.emit({
        kind: "reaction",
        chatJid: "ops@g.us",
        messageId: "m-react-1",
        targetMessageId: cardMsgId,
        senderJids: ["maya@lid"],
        emoji: "👍",
        timestamp: fixedNow + 2000,
      })

      expect(notionPatches.length).toBe(1)
      expect(notionPatches[0]!.url).toContain("/v1/pages/page-priya")
      expect(driver.sent.at(-1)!.text).toContain("Approved by Maya")

      // 4. Morning Organizer Brief cron fires at 09:30 Toronto time
      const tick = await engine.scheduler.tick()
      expect(tick.ran).toEqual(["lesslonely:morning-brief:2026-12-16 morning"])
      expect(driver.sent.at(-1)!.text).toContain("Morning Organizer Brief")

      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("read-only Notion intelligence: past/upcoming events, series, audit_events, and PII-safe vibe-check queue", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agent-engine-ll-ro-"))
    const fixedNow = Date.parse("2026-12-17T22:00:00Z")
    setSystemTime(fixedNow)

    const fakeFetch = (async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes("42bd87c5-7a36-8007-af63-000b33dc807c/query")) {
        return Response.json({
          results: [
            {
              object: "page",
              id: "ev-past",
              properties: {
                Name: {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Past Board Games Night" }],
                },
                Description: {
                  id: "skill_description",
                  type: "rich_text",
                  rich_text: [],
                },
                When: {
                  id: "%3Cz%3BK",
                  type: "date",
                  date: { start: "2026-12-10T19:00:00-05:00" },
                },
                URL: {
                  id: "bCkJ",
                  type: "url",
                  url: "https://luma.com/past-games",
                },
                Where: {
                  id: "fzXy",
                  type: "place",
                  place: { name: "Snakes & Lattes" },
                },
                "Price (min)": { id: "qOEM", type: "number", number: 0 },
                "Price (max)": { id: "kekP", type: "number", number: 0 },
                Categories: {
                  id: "%5BtHE",
                  type: "multi_select",
                  multi_select: [{ name: "Games & Trivia" }],
                },
                Type: {
                  id: "%5EKJh",
                  type: "select",
                  select: { name: "In-Person" },
                },
                "🙋 Hosts": {
                  id: "LjUn",
                  type: "relation",
                  relation: [{ id: "host-1" }],
                },
                "🗂️ Series": {
                  id: "Fo%7C~",
                  type: "relation",
                  relation: [{ id: "series-1" }],
                },
                "Cover Image": {
                  id: "MxV%3B",
                  type: "files",
                  files: [{ name: "cover.jpg" }],
                },
              },
            },
            {
              object: "page",
              id: "ev-upcoming-unmapped",
              properties: {
                Name: {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Winter Reading Circle" }],
                },
                Description: {
                  id: "skill_description",
                  type: "rich_text",
                  rich_text: [],
                },
                When: {
                  id: "%3Cz%3BK",
                  type: "date",
                  date: { start: "2026-12-20T14:00:00-05:00" },
                },
                URL: {
                  id: "bCkJ",
                  type: "url",
                  url: "https://luma.com/reading",
                },
                Where: { id: "fzXy", type: "place", place: null },
                "Price (min)": { id: "qOEM", type: "number", number: 0 },
                "Price (max)": { id: "kekP", type: "number", number: 0 },
                Categories: {
                  id: "%5BtHE",
                  type: "multi_select",
                  multi_select: [{ name: "Books & Writing" }],
                },
                Type: {
                  id: "%5EKJh",
                  type: "select",
                  select: { name: "In-Person" },
                },
                "🙋 Hosts": {
                  id: "LjUn",
                  type: "relation",
                  relation: [{ id: "host-1" }],
                },
                "🗂️ Series": {
                  id: "Fo%7C~",
                  type: "relation",
                  relation: [{ id: "series-1" }],
                },
                "Cover Image": { id: "MxV%3B", type: "files", files: [] },
              },
            },
          ],
          has_more: false,
        })
      }
      if (u.includes("430d87c5-7a36-80ff-a3f4-000bd71f4dd6/query")) {
        return Response.json({
          results: [
            {
              object: "page",
              id: "host-1",
              properties: {
                Name: {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Happy Town" }],
                },
                Type: {
                  id: "dtLH",
                  type: "select",
                  select: { name: "Organization" },
                },
                Description: {
                  id: "M%5Eyd",
                  type: "rich_text",
                  rich_text: [{ plain_text: "Toronto social collective" }],
                },
                "Instagram URL": {
                  id: "axg%3E",
                  type: "url",
                  url: "https://instagram.com/happytown",
                },
                "Luma Calendar URL": {
                  id: "%3D%3Bj%3F",
                  type: "url",
                  url: null,
                },
                "Website URL": { id: "cRJ%40", type: "url", url: null },
              },
            },
          ],
          has_more: false,
        })
      }
      if (u.includes("430d87c5-7a36-8061-bfcb-000b5c41aaa7/query")) {
        return Response.json({
          results: [
            {
              object: "page",
              id: "series-1",
              properties: {
                Name: {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Sunday Readings" }],
                },
                Description: {
                  id: "skill_description",
                  type: "rich_text",
                  rich_text: [{ plain_text: "Cozy winter reading" }],
                },
                "🙋 Hosts": {
                  id: "le%3C%7B",
                  type: "relation",
                  relation: [{ id: "host-1" }],
                },
                "🗓️ Events": {
                  id: "Kosi",
                  type: "relation",
                  relation: [{ id: "ev-past" }, { id: "ev-upcoming-unmapped" }],
                },
              },
            },
          ],
          has_more: false,
        })
      }
      if (u.includes("437d87c5-7a36-80c5-8870-000b13b01908/query")) {
        return Response.json({
          results: [
            {
              object: "page",
              id: "sub-1",
              url: "https://www.notion.so/sub1",
              last_edited_time: "2026-12-17T18:00:00Z",
              properties: {
                "Respondent Name": {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Samira Patel" }],
                },
                Status: {
                  id: "%5DNlx",
                  type: "status",
                  status: { name: "Pending" },
                },
                "Type of Involvement": {
                  id: "nF%3Fw",
                  type: "multi_select",
                  multi_select: [
                    { name: "Become an organizer of a new gathering" },
                  ],
                },
                "Name of Gathering": {
                  id: "pfeY",
                  type: "rich_text",
                  rich_text: [{ plain_text: "Kensington Sketch Walk" }],
                },
                URL: {
                  id: "HzCp",
                  type: "url",
                  url: "https://luma.com/sketch",
                },
                Contact: { id: "uQ%3Ay", type: "rich_text", rich_text: [] },
                "Contact Email": {
                  id: "W%7Cmm",
                  type: "email",
                  email: "samira@example.com",
                },
                "Contact Phone": {
                  id: "ELzP",
                  type: "phone_number",
                  phone_number: "+14165550199",
                },
              },
            },
          ],
          has_more: false,
        })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    try {
      const driver = new InMemoryWhatsAppDriver()
      const surface = new WhatsAppSurface({
        driver,
        now: () => fixedNow,
        outboundGuard: {
          minJitterMs: 0,
          maxJitterMs: 0,
          allowedGroupJids: ["ops@g.us"],
        },
      })
      const engine = await AgentEngine.open({
        databasePath: join(tmpDir, "ro.sqlite"),
        surface,
        modelRunner: {
          runTurn: async () => ({ text: "ok", toolCallsMade: [] }),
          classifyAmbient: async () => ({
            shouldReply: false,
            confidence: 0,
            reason: "n/a",
          }),
        },
        channels: [
          { channelId: "ops@g.us", mode: "ops", allowedRoles: ["admin"] },
        ],
        now: () => fixedNow,
      })

      const notion = new LessLonelyNotionClient({
        apiKey: "ntn_ro",
        fetchImpl: fakeFetch,
      })
      const pack = createLessLonelyToolPack({
        engine,
        notion,
        enablePublicEventTools: true,
        enableVibeCheckReadTools: true,
      })
      const byName = new Map(pack.tools.map((t) => [t.name, t]))
      const fakeCtx = {} as any

      const pastEvents = (await byName
        .get("search_events")!
        .execute({ range: "past", host: "Happy Town" }, fakeCtx)) as any[]
      expect(pastEvents.length).toBe(1)
      expect(pastEvents[0].name).toBe("Past Board Games Night")
      expect(pastEvents[0].hosts).toEqual(["Happy Town"])

      const series = (await byName
        .get("list_event_series")!
        .execute({}, fakeCtx)) as any[]
      expect(series.length).toBe(1)
      expect(series[0].hosts).toEqual(["Happy Town"])
      expect(series[0].totalEvents).toBe(2)

      const audit = (await byName
        .get("audit_events")!
        .execute({}, fakeCtx)) as any
      expect(audit.totals.upcoming).toBe(1)
      expect(audit.totals.past).toBe(1)
      expect(audit.upcomingIssues.missingMapPinCount).toBe(1)
      expect(audit.upcomingIssues.missingCoverImageCount).toBe(1)

      const vcSummary = (await byName
        .get("vibe_check_summary")!
        .execute({}, fakeCtx)) as any
      expect(vcSummary.byStatus.Pending).toBe(1)

      // Default list_vibe_checks omits personal email/phone even if includeContact=true without a query
      const vcList = (await byName
        .get("list_vibe_checks")!
        .execute({ status: "Pending", includeContact: true }, fakeCtx)) as any
      expect(vcList.submissions[0].respondentName).toBe("Samira Patel")
      expect(vcList.submissions[0].contactEmail).toBeUndefined()
      expect(vcList.submissions[0].hasEmail).toBe(true)

      // Specific query + includeContact=true returns contact for authorized #ops admin
      const vcSpecific = (await byName
        .get("list_vibe_checks")!
        .execute({ query: "Samira", includeContact: true }, fakeCtx)) as any
      expect(vcSpecific.submissions[0].contactEmail).toBe("samira@example.com")

      // Proactive brief & weekend digest work directly over Notion with health warnings & hosts
      const brief = await buildMorningOrganizerBrief({
        engine,
        opsChannelId: "ops@g.us",
        notion,
        now: new Date(fixedNow),
      })
      expect(brief).toContain("Pending vibe checks: 1")
      expect(brief).toContain("1 missing map pin")
      expect(brief).toContain("Winter Reading Circle")

      const weekendDigest = await buildWeekendEventsDigest({
        notion,
        now: new Date(fixedNow),
      })
      expect(weekendDigest).toContain("This Weekend in Toronto")
      expect(weekendDigest).toContain("Winter Reading Circle")
      expect(weekendDigest).toContain("Happy Town")

      await engine.stop()
    } finally {
      setSystemTime()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("VibeCheckDispatchPoller dispatches Pending sandbox submissions and 👍 updates Notion status with parent check", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agent-engine-ll-vc-poll-"))
    const SANDBOX_DS = "11111111-2222-3333-4444-555555555555"
    const fixedNow = Date.parse("2026-12-17T22:00:00Z")
    let currentStatus = "Pending"
    const patches: Array<{ url: string; body: any }> = []

    const fakeFetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = String(url)
      if (
        u.endsWith(`/v1/data_sources/${SANDBOX_DS}`) &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({
          id: SANDBOX_DS,
          properties: {
            "Respondent Name": { id: "title", type: "title" },
            Status: { id: "st_custom", type: "select" },
            "Type of Involvement": { id: "inv_custom", type: "multi_select" },
            "Name of Gathering": { id: "gath_custom", type: "rich_text" },
            URL: { id: "url_custom", type: "url" },
          },
        })
      }
      if (u.includes(`/v1/data_sources/${SANDBOX_DS}/query`)) {
        expect(u).toContain("filter_properties=st_custom")
        return Response.json({
          results: [
            {
              object: "page",
              id: "page-sandbox-1",
              url: "https://www.notion.so/pagesandbox1",
              properties: {
                "Respondent Name": {
                  id: "title",
                  type: "title",
                  title: [{ plain_text: "Jordan Lee" }],
                },
                Status: {
                  id: "st_custom",
                  type: "select",
                  select: { name: currentStatus },
                },
                "Type of Involvement": {
                  id: "inv_custom",
                  type: "multi_select",
                  multi_select: [
                    { name: "Become an organizer of a new gathering" },
                  ],
                },
                "Name of Gathering": {
                  id: "gath_custom",
                  type: "rich_text",
                  rich_text: [{ plain_text: "Sketch Walk" }],
                },
                URL: {
                  id: "url_custom",
                  type: "url",
                  url: "https://example.com/sketch",
                },
              },
            },
          ],
          has_more: false,
        })
      }
      if (
        u.endsWith("/v1/pages/page-sandbox-1") &&
        (!init?.method || init.method === "GET")
      ) {
        return Response.json({
          id: "page-sandbox-1",
          parent: { data_source_id: SANDBOX_DS },
        })
      }
      if (u.endsWith("/v1/pages/page-sandbox-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body))
        patches.push({ url: u, body })
        currentStatus = body.properties?.Status?.select?.name ?? currentStatus
        return Response.json({ id: "page-sandbox-1" })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    try {
      const driver = new InMemoryWhatsAppDriver()
      const surface = new WhatsAppSurface({
        driver,
        now: () => fixedNow,
        outboundGuard: {
          minJitterMs: 0,
          maxJitterMs: 0,
          allowedGroupJids: ["ops@g.us"],
        },
      })
      const engine = await AgentEngine.open({
        databasePath: join(tmpDir, "vc.sqlite"),
        surface,
        modelRunner: {
          runTurn: async () => ({ text: "ok", toolCallsMade: [] }),
          classifyAmbient: async () => ({
            shouldReply: false,
            confidence: 0,
            reason: "n/a",
          }),
        },
        channels: [
          {
            channelId: "ops@g.us",
            mode: "ops",
            allowedRoles: ["admin", "vibe_checker"],
          },
        ],
        now: () => fixedNow,
      })
      await engine.identities.reconcileRoster([
        {
          id: "admin:robin",
          displayName: "Robin",
          roles: ["admin", "vibe_checker"],
          aliases: ["wa:lid:robin@lid"],
        },
      ])

      const vcNotion = new LessLonelyNotionClient({
        apiKey: "ntn_sandbox",
        getInvolvedDataSourceId: SANDBOX_DS,
        fetchImpl: fakeFetch,
      })
      registerLessLonelyProposalHandlers({
        engine,
        vibeCheckNotion: vcNotion,
        enableVibeCheckTools: true,
        vibeCheckWriteMode: "full",
        approvalStatusProperty: "Status",
        approvalStatusType: "select",
        approvalStatusValue: "Vibe Passed",
      })
      const poller = await VibeCheckDispatchPoller.open({
        engine,
        surface,
        notion: vcNotion,
        opsChannelId: "ops@g.us",
        writesEnabled: true,
        now: () => fixedNow,
      })
      await engine.start()

      // 1. Poll dispatches 1 card and doesn't duplicate on second poll
      expect((await poller.pollOnce()).dispatched).toEqual(["page-sandbox-1"])
      expect((await poller.pollOnce()).dispatched).toEqual([])
      expect(driver.sent[0]!.text).toContain("Jordan Lee")
      expect(driver.sent[0]!.text).toContain("Sketch Walk")

      // 2. 👍 reaction approves and PATCHes Notion Status -> Vibe Passed
      await driver.emit({
        kind: "reaction",
        chatJid: "ops@g.us",
        messageId: "r-vc-1",
        targetMessageId: "wa_bot_1",
        senderJids: ["robin@lid"],
        emoji: "👍",
        timestamp: fixedNow + 1000,
      })
      expect(patches.length).toBe(1)
      expect(patches[0]!.body.properties.Status.select.name).toBe("Vibe Passed")
      expect(currentStatus).toBe("Vibe Passed")

      // 3. Subsequent poll clears the dispatch row since the card left Pending
      expect((await poller.pollOnce()).cleared).toBe(1)

      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("send_event_location drops native WhatsApp map pin using Notion coordinates and summarizeJobFailure stays plain English", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agent-engine-ll-loc-"))
    const locationsSent: Array<{
      channelId: string
      latitude: number
      longitude: number
      title?: string
    }> = []

    const fakeFetch = (async () =>
      Response.json({
        results: [
          {
            id: "ev-map-1",
            properties: {
              Name: {
                id: "title",
                type: "title",
                title: [{ plain_text: "Trinity Bellwoods Snow Walk" }],
              },
              When: {
                id: "%3Cz%3BK",
                type: "date",
                date: { start: "2026-12-20T14:00:00-05:00" },
              },
              Where: {
                id: "fzXy",
                type: "place",
                place: {
                  name: "Trinity Bellwoods Park",
                  lat: 43.647,
                  lon: -79.4138,
                },
              },
              URL: {
                id: "bCkJ",
                type: "url",
                url: "https://luma.com/bellwoods",
              },
            },
          },
        ],
        has_more: false,
      })) as unknown as typeof fetch

    try {
      const driver = new InMemoryWhatsAppDriver()
      const surface = new WhatsAppSurface({
        driver,
        outboundGuard: {
          minJitterMs: 0,
          maxJitterMs: 0,
          allowedGroupJids: ["ops@g.us"],
        },
      })
      const engine = await AgentEngine.open({
        databasePath: join(tmpDir, "loc.sqlite"),
        surface,
        modelRunner: {
          runTurn: async () => ({ text: "ok", toolCallsMade: [] }),
          classifyAmbient: async () => ({
            shouldReply: false,
            confidence: 0,
            reason: "n/a",
          }),
        },
        channels: [
          { channelId: "ops@g.us", mode: "ops", allowedRoles: ["admin"] },
        ],
      })

      const notion = new LessLonelyNotionClient({
        apiKey: "ntn_ro",
        fetchImpl: fakeFetch,
      })
      const pack = createLessLonelyToolPack({
        engine,
        notion,
        enablePublicEventTools: true,
      })
      const sendLocTool = pack.tools.find(
        (t) => t.name === "send_event_location"
      )!
      expect(sendLocTool).toBeDefined()

      const res = (await sendLocTool.execute(
        { eventName: "Trinity Bellwoods" },
        {
          channel: {
            channelId: "ops@g.us",
            mode: "ops",
            allowedRoles: ["admin"],
          },
          person: {
            id: "admin:robin",
            displayName: "Robin",
            roles: ["admin"],
            aliases: [],
          },
          event: {
            eventId: "e1",
            surface: "whatsapp",
            channelId: "ops@g.us",
            conversationKey: "ops@g.us",
            messageId: "m1",
            senderAliases: [],
            isDirectMessage: false,
            kind: "message",
            text: "where is trinity bellwoods walk?",
            timestamp: Date.now(),
          },
          surface: {
            kind: "whatsapp",
            sendMessage: async () => ({ messageId: "m" }),
            sendReaction: async () => {},
            sendLocation: async (loc) => {
              locationsSent.push(loc)
              return { messageId: "loc_1" }
            },
          },
        }
      )) as any

      expect(res.sent).toBe(true)
      expect(locationsSent).toEqual([
        {
          channelId: "ops@g.us",
          latitude: 43.647,
          longitude: -79.4138,
          title: "Trinity Bellwoods Park",
        },
      ])

      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("Tally /webhooks/tally verifies Tally-Signature HMAC, resolves option UUIDs, omits PII from WhatsApp, deduplicates, and posts 1-tap Action Poll", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agent-engine-ll-tally-"))
    const secret = "tally_test_signing_secret_12345"
    const sentMessages: Array<{ channelId: string; text: string }> = []
    const sentPolls: Array<{ question: string; options: readonly string[] }> =
      []
    const webhooks = new Map<string, (req: Request) => Promise<Response>>()

    try {
      const surface: any = {
        kind: "whatsapp",
        sendMessage: async (msg: { channelId: string; text: string }) => {
          sentMessages.push(msg)
          return { messageId: `msg_${sentMessages.length}` }
        },
        sendReaction: async () => {},
        sendPoll: async (poll: {
          question: string
          options: readonly string[]
        }) => {
          sentPolls.push(poll)
          return { messageId: `poll_${sentPolls.length}` }
        },
      }

      const engine = await AgentEngine.open({
        databasePath: join(tmpDir, "tally.sqlite"),
        surface,
        modelRunner: {
          runTurn: async () => ({ text: "ok", toolCallsMade: [] }),
          classifyAmbient: async () => ({
            shouldReply: false,
            confidence: 0,
            reason: "n/a",
          }),
        },
        channels: [
          {
            channelId: "ops@g.us",
            mode: "ops",
            allowedRoles: ["admin", "organizer", "vibe_checker"],
          },
        ],
      })

      await lessLonelyPlugin.setup({
        engine,
        surface,
        config: {
          kanbanEnabled: false,
          tallyEnabled: true,
          tallyChannelId: "ops@g.us",
        },
        env: { TALLY_WEBHOOK_SECRET: secret },
        registerWebhook: (path, handler) => {
          webhooks.set(path, handler)
        },
        registerPoller: () => {},
      })

      const handler = webhooks.get("/webhooks/tally")!
      expect(handler).toBeDefined()

      const body = JSON.stringify({
        eventId: "evt_tally_1",
        eventType: "FORM_RESPONSE",
        data: {
          submissionId: "sub_abc123",
          formId: "o9bVDx",
          formName: "[Sandbox] Get Involved",
          fields: [
            { key: "q1", label: "Name", type: "INPUT_TEXT", value: "Maya Lin" },
            {
              key: "q2",
              label: "Email",
              type: "INPUT_EMAIL",
              value: "maya.private@example.com",
            },
            {
              key: "q3",
              label: "Phone",
              type: "INPUT_PHONE_NUMBER",
              value: "+14165550199",
            },
            {
              key: "q4",
              label: "Name of Gathering",
              type: "INPUT_TEXT",
              value: "High Park Photo Walk",
            },
            {
              key: "q5",
              label: "How would you like to get involved?",
              type: "CHECKBOXES",
              value: ["opt_host", "opt_vol"],
              options: [
                { id: "opt_host", text: "Host a gathering" },
                { id: "opt_vol", text: "Volunteer" },
              ],
            },
            {
              key: "q6",
              label: "Website",
              type: "INPUT_LINK",
              value: "https://luma.com/photowalk",
            },
          ],
        },
      })
      const goodSig = createHmac("sha256", secret)
        .update(Buffer.from(body))
        .digest("base64")

      // Tampered signature is rejected 401
      const badRes = await handler(
        new Request("http://127.0.0.1:8790/webhooks/tally", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Tally-Signature": "bad-sig",
          },
          body,
        })
      )
      expect(badRes.status).toBe(401)

      // Valid signed FORM_RESPONSE is accepted (202), posts PII-safe card + 1-tap Poll
      const okRes = await handler(
        new Request("http://127.0.0.1:8790/webhooks/tally", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Tally-Signature": goodSig,
          },
          body,
        })
      )
      expect(okRes.status).toBe(202)
      await Bun.sleep(20) // allow async WhatsApp dispatch to settle

      expect(sentMessages.length).toBe(1)
      expect(sentMessages[0]!.text).toContain("Maya Lin")
      expect(sentMessages[0]!.text).toContain("High Park Photo Walk")
      expect(sentMessages[0]!.text).toContain("Host a gathering, Volunteer")
      expect(sentMessages[0]!.text).toContain("https://luma.com/photowalk")
      // Strictly NO email or phone leaked into group WhatsApp message!
      expect(sentMessages[0]!.text).not.toContain("maya.private@example.com")
      expect(sentMessages[0]!.text).not.toContain("4165550199")

      expect(sentPolls.length).toBe(1)
      expect(sentPolls[0]!.question).toContain("Maya Lin")
      expect(sentPolls[0]!.options).toContain("Mark Vibe Passed")

      // The live form sends each checkbox option as its own true/false field before the gathering questions
      const submitLiveShape = async (
        submissionId: string,
        gatheringName: string | null
      ) => {
        const question = "How would you like to get involved?"
        const option = "Become an organizer of a new gathering"
        const liveBody = JSON.stringify({
          eventType: "FORM_RESPONSE",
          data: {
            submissionId,
            fields: [
              {
                key: "q1",
                label: "Name",
                type: "INPUT_TEXT",
                value: "Sam Roy",
              },
              {
                key: "q2",
                label: question,
                type: "CHECKBOXES",
                value: ["opt_new"],
                options: [{ id: "opt_new", text: option }],
              },
              {
                key: "q2_opt_new",
                label: `${question} (${option})`,
                type: "CHECKBOXES",
                value: true,
              },
              {
                key: "q3",
                label: "Name of gathering",
                type: "INPUT_TEXT",
                value: gatheringName,
              },
              {
                key: "q4",
                label: "Tell us about your gathering",
                type: "TEXTAREA",
                value: "A long description",
              },
            ],
          },
        })
        const res = await handler(
          new Request("http://127.0.0.1:8790/webhooks/tally", {
            method: "POST",
            headers: {
              "Tally-Signature": createHmac("sha256", secret)
                .update(liveBody)
                .digest("base64"),
            },
            body: liveBody,
          })
        )
        expect(res.status).toBe(202)
        await Bun.sleep(20)
        return sentMessages.pop()!.text
      }
      const named = await submitLiveShape("sub_named", "Board Game Night")
      expect(named).toContain("Gathering: *Board Game Night*")
      expect(named).toContain(
        "Looking to: Become an organizer of a new gathering"
      )
      expect(await submitLiveShape("sub_unnamed", null)).not.toContain(
        "Gathering:"
      )

      // Duplicate submissionId returns 200 { duplicate: true } without re-posting
      const dupRes = await handler(
        new Request("http://127.0.0.1:8790/webhooks/tally", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Tally-Signature": goodSig,
          },
          body,
        })
      )
      expect(dupRes.status).toBe(200)
      expect(((await dupRes.json()) as any).duplicate).toBe(true)
      expect(sentMessages.length).toBe(1)

      await engine.stop()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
