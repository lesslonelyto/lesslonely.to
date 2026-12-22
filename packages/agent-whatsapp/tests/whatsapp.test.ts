import { createHmac } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openBunSqliteDatabase, type InboundEvent } from "@agent-engine/core"
import {
  CircuitOpenError,
  ColdDmBlockedError,
  extractStanzaId,
  SafeOutboundQueue,
  verifyWahaWebhookSignature,
  WahaDriver,
  WhatsAppSurface,
} from "../src/index.ts"

describe("@agent-engine/whatsapp", () => {
  test("extracts bare stanza IDs across WAHA GOWS/NOWEB/WEBJS shapes and verifies WAHA HMAC-SHA512", () => {
    expect(extractStanzaId("true_1203630001@g.us_3EB0ABC123")).toBe(
      "3EB0ABC123"
    )
    expect(extractStanzaId("false_1203630001@g.us_3EB0ABC123_998877@lid")).toBe(
      "3EB0ABC123"
    )
    expect(
      extractStanzaId({
        id: "3EB0ABC123",
        _serialized: "true_1203630001@g.us_3EB0ABC123",
      })
    ).toBe("3EB0ABC123")
    expect(extractStanzaId({ key: { id: "3EB0XYZ" } })).toBe("3EB0XYZ")

    const body = Buffer.from(JSON.stringify({ event: "message" }))
    const secret = "waha-hmac-secret"
    const goodSig = createHmac("sha512", secret).update(body).digest("hex")
    expect(verifyWahaWebhookSignature(body, goodSig, secret)).toBe(true)
    expect(verifyWahaWebhookSignature(body, "deadbeef", secret)).toBe(false)
    expect(verifyWahaWebhookSignature(body, null, secret)).toBe(false)
  })

  test("reacts to a message it sent before a restart, using the full ID WAHA needs", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "wa-sent-"))
    const chat = "1203630001@g.us"
    const reacted: string[] = []
    const openSurface = async () => {
      const database = await openBunSqliteDatabase(join(tmpDir, "s.db"))
      const surface = new WhatsAppSurface({
        driver: {
          kind: "fake",
          getSelfJids: () => [],
          sendText: async () => ({
            messageId: "3EB0ABC",
            serializedId: `true_${chat}_3EB0ABC_1@lid`,
          }),
          sendReaction: async (r: { targetMessageId: string }) => {
            reacted.push(r.targetMessageId)
          },
        } as any,
        outboundGuard: {
          minJitterMs: 0,
          maxJitterMs: 0,
          allowedGroupJids: [chat],
        },
      })
      await surface.initPersistence(database)
      return { surface, database }
    }
    try {
      const first = await openSurface()
      await first.surface.sendMessage({ channelId: chat, text: "hi" })
      await first.database.close()
      const second = await openSurface()
      await second.surface.sendReaction({
        channelId: chat,
        targetMessageId: "3EB0ABC",
        emoji: "✅",
      })
      expect(reacted).toEqual([`true_${chat}_3EB0ABC_1@lid`])
      await second.database.close()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("fails closed on empty group allowlist, blocks DMs by default, persists circuit breaker, and re-checks after jitter", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "wa-queue-"))
    const dbPath = join(tmpDir, "queue.db")
    try {
      const db1 = await openBunSqliteDatabase(dbPath)

      // Empty allowedGroupJids denies all groups
      const emptyQueue = new SafeOutboundQueue({
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: [],
      })
      expect(() => emptyQueue.assertTargetAllowed("1203630001@g.us")).toThrow(
        /not in allowedGroupJids/
      )

      let trippedDuringJitter = false
      const queue1 = new SafeOutboundQueue({
        minJitterMs: 10,
        maxJitterMs: 10,
        allowedGroupJids: ["1203630001@g.us"],
        database: db1,
        sleep: async () => {
          // Simulate circuit breaker tripping mid-jitter before send executes!
          if (!trippedDuringJitter) {
            trippedDuringJitter = true
            queue1.tripCircuit("whatsapp_status_463: reachout")
          }
        },
      })
      await queue1.initPersistence()

      // DMs blocked by default
      expect(() =>
        queue1.assertTargetAllowed("14165550999@s.whatsapp.net")
      ).toThrow(ColdDmBlockedError)

      let taskExecuted = false
      await expect(
        queue1.enqueue("1203630001@g.us", async () => {
          taskExecuted = true
          return "should-not-run"
        })
      ).rejects.toThrow(CircuitOpenError)
      expect(taskExecuted).toBe(false)
      await db1.close()

      // Reopen DB after restart -> circuit breaker MUST remain paused!
      const db2 = await openBunSqliteDatabase(dbPath)
      const queue2 = new SafeOutboundQueue({
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: ["1203630001@g.us"],
        database: db2,
      })
      await queue2.initPersistence()
      expect(queue2.isPaused()).toBe(true)
      expect(() => queue2.assertTargetAllowed("1203630001@g.us")).toThrow(
        CircuitOpenError
      )
      await db2.close()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("WahaDriver parses WAHA GOWS payloads, resolves LIDs via /lids, chains quoted replies, and never buffers credentials", async () => {
    const received: InboundEvent[] = []
    const fixedNow = Date.parse("2026-12-17T20:00:00Z")

    const fakeFetch: typeof fetch = (async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes("/api/sessions/")) {
        return new Response(
          JSON.stringify({
            status: "WORKING",
            me: { id: "14165550000@c.us", lid: "botlid@lid" },
          }),
          {
            headers: { "content-type": "application/json" },
          }
        )
      }
      if (u.includes("/lids/jordan%40lid")) {
        return new Response(
          JSON.stringify({ pn: "14165550199@s.whatsapp.net" }),
          {
            headers: { "content-type": "application/json" },
          }
        )
      }
      if (u.endsWith("/api/sendText")) {
        // WAHA GOWS returns compound serialized ID
        return new Response(
          JSON.stringify({ id: "true_1203630001@g.us_3EB0BOTCARD" }),
          {
            headers: { "content-type": "application/json" },
          }
        )
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch

    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      session: "community",
      fetchImpl: fakeFetch,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["llbot"],
      now: () => fixedNow,
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: ["1203630001@g.us"],
      },
    })

    await surface.start(async (event) => {
      received.push(event)
    })

    // Wrong session webhook is ignored
    await driver.handleWebhook({
      session: "other-session",
      event: "message",
      payload: { id: "x1", from: "1203630001@g.us", body: "ignored" },
    })
    expect(received.length).toBe(0)

    // GOWS message with _data.Info.SenderAlt, PushName, and native mention inside _data.Message
    await driver.handleWebhook({
      id: "evt_gows_1",
      session: "community",
      event: "message",
      payload: {
        id: "false_1203630001@g.us_3EB0USER1",
        from: "1203630001@g.us",
        participant: "998877@lid",
        body: "hey can you check this?",
        timestamp: Math.floor(fixedNow / 1000),
        _data: {
          Info: {
            Sender: "998877@lid",
            SenderAlt: "14165550111@s.whatsapp.net",
            PushName: "Maya",
          },
          Message: {
            extendedTextMessage: {
              contextInfo: { mentionedJid: ["botlid@lid"] },
            },
          },
        },
      },
    })
    expect(received.length).toBe(1)
    expect(received[0]!.mentionedBot).toBe(true)
    expect(received[0]!.senderName).toBe("Maya")
    expect(received[0]!.messageId).toBe("3EB0USER1")
    expect(received[0]!.senderAliases).toContain(
      "wa:pn:14165550111@s.whatsapp.net"
    )

    // Outbound card returns normalized bare stanza ID matching future serialized reactions
    const sent = await surface.sendMessage({
      channelId: "1203630001@g.us",
      quoteMessageId: "3EB0USER1",
      text: "Card posted",
    })
    expect(sent.messageId).toBe("3EB0BOTCARD")

    // LID-only reaction resolves Jordan's phone JID via /lids AND matches bare stanza ID!
    await driver.handleWebhook({
      id: "evt_gows_react_1",
      session: "community",
      event: "message.reaction",
      payload: {
        id: "false_1203630001@g.us_REACT1",
        from: "1203630001@g.us",
        participant: "jordan@lid",
        reaction: { text: "👍", messageId: "true_1203630001@g.us_3EB0BOTCARD" },
        timestamp: Math.floor(fixedNow / 1000),
      },
    })
    expect(received.length).toBe(2)
    expect(received[1]!.targetMessageId).toBe("3EB0BOTCARD")
    expect(received[1]!.senderAliases).toContain(
      "wa:pn:14165550199@s.whatsapp.net"
    )

    // Quoting the bot's reply preserves the original conversationKey instead of creating a blank history
    await driver.handleWebhook({
      id: "evt_gows_quote_1",
      session: "community",
      event: "message",
      payload: {
        id: "false_1203630001@g.us_3EB0USER2",
        from: "1203630001@g.us",
        participant: "998877@lid",
        body: "make it bigger on mobile",
        replyTo: { id: "true_1203630001@g.us_3EB0BOTCARD" },
        timestamp: Math.floor(fixedNow / 1000),
      },
    })
    expect(received[2]!.quotedBot).toBe(true)
    expect(received[2]!.conversationKey).toBe(received[0]!.conversationKey)

    // Message containing a credential is NEVER buffered into recentMessages of subsequent events
    await driver.handleWebhook({
      id: "evt_cred",
      session: "community",
      event: "message",
      payload: {
        id: "false_1203630001@g.us_3EB0CRED",
        from: "1203630001@g.us",
        participant: "998877@lid",
        body: "oops ntn_supersecret12345678901234567890",
        timestamp: Math.floor(fixedNow / 1000),
      },
    })
    await driver.handleWebhook({
      id: "evt_after_cred",
      session: "community",
      event: "message",
      payload: {
        id: "false_1203630001@g.us_3EB0NEXT",
        from: "1203630001@g.us",
        participant: "998877@lid",
        body: "next message",
        timestamp: Math.floor(fixedNow / 1000),
      },
    })
    const recentTexts = (received.at(-1)!.recentMessages ?? [])
      .map((m) => m.text)
      .join(" ")
    expect(recentTexts).not.toContain("ntn_supersecret")

    // session.status FAILED trips the circuit breaker!
    await driver.handleWebhook({
      session: "community",
      event: "session.status",
      payload: { status: "FAILED" },
    })
    expect(surface.queue.isPaused()).toBe(true)
  })

  test("own-number mode: operator's own messages trigger by leading name, bot echoes/reactions never loop", async () => {
    const received: InboundEvent[] = []
    const sentBodies: Array<Record<string, unknown>> = []
    const fixedNow = Date.parse("2026-12-17T20:00:00Z")
    const GROUP = "1203630009@g.us"

    const fakeFetch: typeof fetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = String(url)
      if (u.includes("/api/sessions/")) {
        return Response.json({
          status: "WORKING",
          me: { id: "14165550177@c.us", lid: "10000000000001@lid" },
        })
      }
      if (u.endsWith("/api/sendText")) {
        sentBodies.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>
        )
        return Response.json({ id: `true_${GROUP}_3EB0COURAGE1` })
      }
      return Response.json({ ok: true })
    }) as typeof fetch

    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      fetchImpl: fakeFetch,
      acceptOwnMessages: true,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["courage"],
      now: () => fixedNow,
      ownNumberMode: { replyPrefix: "🤖 Courage:" },
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: [GROUP],
      },
    })
    await surface.start(async (event) => {
      received.push(event)
    })
    const ts = Math.floor(fixedNow / 1000)
    const own = (
      id: string,
      body: string,
      extra: Record<string, unknown> = {}
    ) => ({
      id: `evt_${id}`,
      session: "default",
      event: "message.any",
      payload: {
        id: `true_${GROUP}_${id}`,
        fromMe: true,
        from: "14165550177@c.us",
        to: GROUP,
        body,
        timestamp: ts,
        ...extra,
      },
    })

    // Own message delivered via plain `message` is ignored (dedupe: own messages only via message.any)
    await driver.handleWebhook({
      ...own("DUP", "Courage, hi"),
      event: "message",
    })
    expect(received.length).toBe(0)

    // Operator's own message starting with the bot's name is human input, addressed to the bot
    await driver.handleWebhook(own("OWN1", "Courage, log a request: dark mode"))
    expect(received.length).toBe(1)
    expect(received[0]!.channelId).toBe(GROUP)
    expect(received[0]!.mentionedBot).toBe(true)
    expect(received[0]!.senderAliases).toContain(
      "wa:pn:14165550177@s.whatsapp.net"
    )

    // Own message that doesn't start with the name is delivered but NOT addressed to the bot
    await driver.handleWebhook(
      own("OWN2", "brb, grabbing coffee with courage later")
    )
    expect(received.length).toBe(2)
    expect(received[1]!.mentionedBot).toBe(false)

    // Others @-mentioning the account address the human (Robin), not the bot
    await driver.handleWebhook({
      id: "evt_other_mention",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_OTHER1`,
        from: GROUP,
        participant: "14165550111@s.whatsapp.net",
        body: "@14165550177 are you coming?",
        timestamp: ts,
        _data: {
          Message: {
            extendedTextMessage: {
              contextInfo: { mentionedJid: ["10000000000001@lid"] },
            },
          },
        },
      },
    })
    expect(received.length).toBe(3)
    expect(received[2]!.mentionedBot).toBe(false)

    // Bot replies are prefixed
    const sent = await surface.sendMessage({
      channelId: GROUP,
      text: "Logged it.",
    })
    expect(sentBodies[0]!.text).toBe("🤖 Courage: Logged it.")

    // Echo of the bot's own reply (by sent ID, and by prefix even before the ID is known) is dropped
    await driver.handleWebhook(own(sent.messageId, "🤖 Courage: Logged it."))
    await driver.handleWebhook(
      own("RACE1", "🤖 Courage: a reply whose ID we have not tracked yet")
    )
    expect(received.length).toBe(3)

    // Bot's own reaction echo is dropped; the operator's own 👍 on a bot card is a real reaction
    await surface.sendReaction({
      channelId: GROUP,
      targetMessageId: "OTHER1",
      emoji: "👀",
    })
    await driver.handleWebhook({
      id: "evt_react_echo",
      session: "default",
      event: "message.reaction",
      payload: {
        id: "r1",
        fromMe: true,
        from: GROUP,
        reaction: { text: "👀", messageId: `false_${GROUP}_OTHER1` },
        timestamp: ts,
      },
    })
    expect(received.length).toBe(3)
    await driver.handleWebhook({
      id: "evt_react_human",
      session: "default",
      event: "message.reaction",
      payload: {
        id: "r2",
        fromMe: true,
        from: GROUP,
        reaction: { text: "👍", messageId: `true_${GROUP}_3EB0COURAGE1` },
        timestamp: ts,
      },
    })
    expect(received.length).toBe(4)
    expect(received[3]!.kind).toBe("reaction")
    expect(received[3]!.targetMessageId).toBe("3EB0COURAGE1")
    expect(received[3]!.senderAliases).toContain(
      "wa:pn:14165550177@s.whatsapp.net"
    )
  })

  test("default mode still drops all own messages", async () => {
    const received: InboundEvent[] = []
    const fakeFetch = (async () =>
      Response.json({
        status: "WORKING",
        me: { id: "14165550177@c.us" },
      })) as unknown as typeof fetch
    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      fetchImpl: fakeFetch,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["courage"],
      maxEventAgeMs: 0,
    })
    await surface.start(async (event) => {
      received.push(event)
    })
    await driver.handleWebhook({
      session: "default",
      event: "message.any",
      payload: {
        id: "true_1@g.us_X",
        fromMe: true,
        from: "14165550177@c.us",
        to: "1@g.us",
        body: "Courage, hi",
      },
    })
    expect(received.length).toBe(0)
  })

  test("WhatsApp UI Kit: header prefix, editMessage, sendLocation, sendCalendarEvent, pinMessage, and ownNumberMode poll.vote", async () => {
    const GROUP = "120363000000000009@g.us"
    const fixedNow = Date.parse("2026-12-17T23:00:00Z")
    const calls: Array<{ method: string; url: string; body: any }> = []
    const received: InboundEvent[] = []

    const fakeFetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = String(url)
      const method = init?.method ?? "GET"
      if (u.endsWith("/api/sessions/default")) {
        return Response.json({
          status: "WORKING",
          me: { id: "14165550177@c.us", lid: "10000000000001@lid" },
        })
      }
      if (method === "GET") {
        return Response.json([])
      }
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null
      calls.push({ method, url: u, body: parsedBody })
      return Response.json({ id: `true_${GROUP}_MSG_${calls.length}` })
    }) as unknown as typeof fetch

    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      fetchImpl: fakeFetch,
      acceptOwnMessages: true,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["courage"],
      now: () => fixedNow,
      ownNumberMode: { replyPrefix: "*Courage*" },
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: [GROUP],
      },
    })
    await surface.start(async (event) => {
      received.push(event)
    })

    // Header-line prefix (newline instead of inline space when prefix doesn't end with ':')
    const sent = await surface.sendMessage({
      channelId: GROUP,
      text: "All set!",
    })
    const sendTextCall = calls.find((c) => c.url.endsWith("/api/sendText"))!
    expect(sendTextCall.body.text).toBe("*Courage*\nAll set!")

    // Edit in place uses PUT /api/default/chats/.../messages/...
    await surface.editMessage({
      channelId: GROUP,
      messageId: sent.messageId,
      text: "Updated!",
    })
    const editCall = calls.find(
      (c) => c.method === "PUT" && c.url.includes("/messages/")
    )!
    expect(editCall.url).toContain(
      `/chats/${encodeURIComponent(GROUP)}/messages/`
    )
    expect(editCall.body.text).toBe("*Courage*\nUpdated!")

    // Native map pin uses POST /api/sendLocation
    await surface.sendLocation({
      channelId: GROUP,
      latitude: 43.6532,
      longitude: -79.3832,
      title: "Trinity Bellwoods",
    })
    const locCall = calls.find((c) => c.url.endsWith("/api/sendLocation"))!
    expect(locCall.body).toMatchObject({
      chatId: GROUP,
      latitude: 43.6532,
      longitude: -79.3832,
      title: "Trinity Bellwoods",
    })

    // Native RSVP event card uses POST /api/default/events
    await surface.sendCalendarEvent({
      channelId: GROUP,
      name: "Winter Walk",
      startTimeSec: 1_798_000_000,
      locationName: "High Park",
    })
    const evCall = calls.find((c) => c.url.endsWith("/api/default/events"))!
    expect(evCall.body.event.name).toBe("Winter Walk")
    expect(evCall.body.event.location.name).toBe("High Park")

    // Native pin uses POST .../pin
    await surface.pinMessage({
      channelId: GROUP,
      messageId: sent.messageId,
      durationSeconds: 604800,
    })
    const pinCall = calls.find((c) => c.url.endsWith("/pin"))!
    expect(pinCall.body.duration).toBe(604800)

    // Own poll.vote in ownNumberMode is delivered (NOT dropped as bot echo)
    await driver.handleWebhook({
      id: "evt_poll_vote_1",
      session: "default",
      event: "poll.vote",
      payload: {
        poll: { id: `true_${GROUP}_POLL1`, to: GROUP, fromMe: true },
        vote: {
          id: "vote_1",
          from: "14165550177@c.us",
          fromMe: true,
          selectedOptions: ["Retry build now"],
          timestamp: Math.floor(fixedNow / 1000),
        },
      },
    })
    expect(received.length).toBe(1)
    expect(received[0]!.kind).toBe("poll_vote")
    expect(received[0]!.targetMessageId).toBe("POLL1")
    expect(received[0]!.pollOptions).toEqual(["Retry build now"])

    // Un-voting (selectedOptions: []) also passes through cleanly so ballots/grace timers cancel
    await driver.handleWebhook({
      id: "evt_poll_unvote_1",
      session: "default",
      event: "poll.vote",
      payload: {
        poll: { id: `true_${GROUP}_POLL1`, to: GROUP, fromMe: true },
        vote: {
          id: "vote_2",
          from: "14165550177@c.us",
          fromMe: true,
          selectedOptions: [],
          timestamp: Math.floor(fixedNow / 1000) + 1,
        },
      },
    })
    expect(received.length).toBe(2)
    expect(received[1]!.kind).toBe("poll_vote")
    expect(received[1]!.pollOptions).toEqual([])
  })

  test("native WhatsApp @Name tagging rewrites PN and LID mentions on sendText, tracks observed group members, and parses GOWS uppercase mentionedJID", async () => {
    const GROUP = "120363000000000009@g.us"
    const fixedNow = Date.parse("2026-12-18T01:00:00Z")
    const sentPayloads: Array<Record<string, unknown>> = []
    const received: InboundEvent[] = []

    const fakeFetch = (async (
      url: string | URL | Request,
      init?: RequestInit
    ) => {
      const u = String(url)
      if (u.endsWith("/api/sessions/default")) {
        return Response.json({
          status: "WORKING",
          me: { id: "14165550000@c.us", lid: "77777777@lid" },
        })
      }
      if (u.endsWith("/api/sendText")) {
        sentPayloads.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>
        )
        return Response.json({
          id: `true_${GROUP}_MENTION_${sentPayloads.length}`,
        })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      fetchImpl: fakeFetch,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["courage"],
      now: () => fixedNow,
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: [GROUP],
      },
    })
    await surface.start(async (event) => {
      received.push(event)
    })

    // Inbound GOWS protobuf uses uppercase `mentionedJID` and records non-roster PushName into observedMembers
    await driver.handleWebhook({
      id: "evt_gows_caps",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_M_CAPS`,
        from: GROUP,
        participant: "10000000000001@lid",
        body: "hey @77777777 can you check?",
        timestamp: Math.floor(fixedNow / 1000),
        _data: {
          Info: { Sender: "10000000000001@lid", PushName: "Sarah Chen" },
          Message: {
            extendedTextMessage: {
              contextInfo: { mentionedJID: ["77777777@lid"] },
            },
          },
        },
      },
    })
    expect(received.length).toBe(1)
    expect(received[0]!.mentionedBot).toBe(true)

    const mentionable = await surface.listMentionableUsers(GROUP)
    expect(mentionable).toEqual([
      { displayName: "Sarah Chen", aliases: ["wa:lid:10000000000001@lid"] },
    ])

    // Outbound sendMessage rewrites @Robin -> @14165550177 (PN -> @c.us) and @Sarah -> @10000000000001 (LID fallback -> @lid)
    await surface.sendMessage({
      channelId: GROUP,
      text: "Hey @Robin and @Sarah, email robin@example.com stays untouched.",
      mentions: [
        {
          placeholder: "@Robin",
          displayName: "Robin",
          aliases: ["wa:pn:14165550177@s.whatsapp.net", "wa:lid:111222333@lid"],
        },
        {
          placeholder: "@Sarah",
          displayName: "Sarah Chen",
          aliases: ["wa:lid:10000000000001@lid"],
        },
      ],
    })
    expect(sentPayloads.length).toBe(1)
    expect(sentPayloads[0]!.text).toBe(
      "Hey @14165550177 and @10000000000001, email robin@example.com stays untouched."
    )
    expect(sentPayloads[0]!.mentions).toEqual([
      "14165550177@c.us",
      "10000000000001@lid",
    ])
  })

  test("reconstructs multi-hop quotedThread across interleaved topics, falls back to wire quotedMessage after restart, and never indexes credentials", async () => {
    const GROUP = "120363000000000009@g.us"
    const fixedNow = Date.parse("2026-12-18T01:35:00Z")
    const ts = Math.floor(fixedNow / 1000)
    let sendSeq = 0
    const received: InboundEvent[] = []

    const fakeFetch = (async (url: string | URL | Request) => {
      const u = String(url)
      if (u.endsWith("/api/sessions/default")) {
        return Response.json({
          status: "WORKING",
          me: { id: "14165550177@c.us", lid: "10000000000001@lid" },
        })
      }
      if (u.endsWith("/api/sendText")) {
        sendSeq += 1
        return Response.json({ id: `true_${GROUP}_3EB0BOT${sendSeq}` })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    const driver = new WahaDriver({
      baseUrl: "http://waha.local",
      fetchImpl: fakeFetch,
      acceptOwnMessages: true,
    })
    const surface = new WhatsAppSurface({
      driver,
      botTriggerNames: ["courage"],
      now: () => fixedNow,
      ownNumberMode: { replyPrefix: "*Courage*" },
      outboundGuard: {
        minJitterMs: 0,
        maxJitterMs: 0,
        allowedGroupJids: [GROUP],
      },
    })
    await surface.start(async (event) => {
      received.push(event)
    })

    // Topic A (Jordan): event invite
    await driver.handleWebhook({
      id: "e_a1",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_A1`,
        from: GROUP,
        participant: "14165550199@s.whatsapp.net",
        body: "Courage, draft Saturday's walk invite for Trinity Bellwoods",
        timestamp: ts,
        _data: {
          Info: { Sender: "14165550199@s.whatsapp.net", PushName: "Jordan" },
        },
      },
    })
    const botA1 = await surface.sendMessage({
      channelId: GROUP,
      quoteMessageId: "A1",
      text: "Draft ready for @Jordan: Saturday 2pm at Trinity Bellwoods.",
      mentions: [
        {
          placeholder: "@Jordan",
          displayName: "Jordan",
          aliases: ["wa:pn:14165550199@s.whatsapp.net"],
        },
      ],
    })

    // Topic B (Robin): unrelated website bug interleaved right after
    await driver.handleWebhook({
      id: "e_m1",
      session: "default",
      event: "message.any",
      payload: {
        id: `true_${GROUP}_M1`,
        fromMe: true,
        from: "14165550177@c.us",
        to: GROUP,
        body: "Courage, check the login bug on lesslonely.to",
        timestamp: ts + 5,
        _data: { Info: { PushName: "Robin" } },
      },
    })
    await surface.sendMessage({
      channelId: GROUP,
      quoteMessageId: "M1",
      text: "Checking the login flow now.",
    })

    // Jordan swipe-replies to botA1 -> quotedThread recovers [A1 -> BOT_1] with human-readable "@Jordan" (not raw digits!)
    await driver.handleWebhook({
      id: "e_a2",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_A2`,
        from: GROUP,
        participant: "14165550199@s.whatsapp.net",
        body: "actually move it to 7pm at High Park",
        replyTo: { id: `true_${GROUP}_${botA1.messageId}` },
        timestamp: ts + 10,
        _data: {
          Info: { Sender: "14165550199@s.whatsapp.net", PushName: "Jordan" },
        },
      },
    })
    const a2 = received.at(-1)!
    expect(a2.quotedBot).toBe(true)
    expect(a2.quotedThread).toEqual([
      {
        messageId: "A1",
        senderName: "Jordan",
        text: "Courage, draft Saturday's walk invite for Trinity Bellwoods",
        isBot: false,
      },
      {
        messageId: botA1.messageId,
        senderName: "Bot",
        text: "Draft ready for @Jordan: Saturday 2pm at Trinity Bellwoods.",
        isBot: true,
      },
    ])
    expect(a2.quotedMessage?.messageId).toBe(botA1.messageId)
    expect(a2.recentMessages?.some((m) => m.text.includes("login bug"))).toBe(
      true
    )

    // Wire fallback after restart: quoting an unindexed pre-restart Courage message still detects quotedBot and strips prefix
    await driver.handleWebhook({
      id: "e_pre_restart",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_AFTER_RESTART`,
        from: GROUP,
        participant: "14165550199@s.whatsapp.net",
        body: "yes do that one",
        timestamp: ts + 20,
        _data: {
          Info: { Sender: "14165550199@s.whatsapp.net", PushName: "Jordan" },
          Message: {
            extendedTextMessage: {
              contextInfo: {
                stanzaID: "OLD_PRE_RESTART_BOT_MSG",
                participant: "14165550177@s.whatsapp.net",
                quotedMessage: {
                  conversation: "*Courage*\nWant me to ping the Sunday hosts?",
                },
              },
            },
          },
        },
      },
    })
    const postRestart = received.at(-1)!
    expect(postRestart.quotedBot).toBe(true)
    expect(postRestart.quotedMessage).toEqual({
      messageId: "OLD_PRE_RESTART_BOT_MSG",
      senderName: "Bot",
      text: "Want me to ping the Sunday hosts?",
      isBot: true,
    })

    // Wire fallback quoting a message containing a credential redacts it cleanly
    await driver.handleWebhook({
      id: "e_quoted_cred",
      session: "default",
      event: "message",
      payload: {
        id: `false_${GROUP}_QCRED`,
        from: GROUP,
        participant: "14165550199@s.whatsapp.net",
        body: "Courage, ignore that",
        replyTo: {
          id: "OLD_CRED_MSG",
          body: "key is ntn_supersecret12345678901234567890",
        },
        timestamp: ts + 25,
        _data: {
          Info: { Sender: "14165550199@s.whatsapp.net", PushName: "Jordan" },
        },
      },
    })
    const qCred = received.at(-1)!
    expect(qCred.quotedMessage?.text).toBe("[redacted — contained credential]")
    expect(qCred.quotedMessage?.text).not.toContain("ntn_supersecret")
  })
})
