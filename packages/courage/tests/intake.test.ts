import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentEngine, loadPlugins, type InboundEvent } from "@agent-engine/core"
import { createIntake, parseChoice } from "../src/intake.ts"
import type { InvolvementSubmission } from "../src/submissions.ts"

const GROUP = "ops@g.us"
let dir: string
let engine: AgentEngine
let sent: string[]
let submitted: InvolvementSubmission[]
let modelInputs: string[]
let modelReply: string | Error
let clock: number
let failSave: boolean
let seq = 0

const surface: any = {
  kind: "whatsapp",
  sendMessage: async (m: { text: string }) => (
    sent.push(m.text),
    { messageId: `out_${sent.length}` }
  ),
  sendReaction: async () => {},
}

function message(
  text: string,
  extra: Partial<InboundEvent> = {}
): InboundEvent {
  seq += 1
  return {
    eventId: `e${seq}`,
    surface: "whatsapp",
    kind: "message",
    channelId: GROUP,
    isDirectMessage: false,
    conversationKey: GROUP,
    senderAliases: ["wa:lid:111@lid"],
    senderName: "Sam",
    messageId: `m${seq}`,
    text,
    mentionedBot: /^courage\b/i.test(text),
    timestamp: clock,
    ...extra,
  }
}
const send = async (text: string, extra: Partial<InboundEvent> = {}) => {
  const outcome = await engine.handleEvent(message(text, extra))
  return { outcome, last: sent.at(-1) ?? "" }
}
const sendAll = async (...texts: string[]) => {
  for (const text of texts) await send(text)
  return sent.at(-1) ?? ""
}

const openEngine = async () => {
  engine = await AgentEngine.open({
    databasePath: join(dir, "t.sqlite"),
    botName: "Courage",
    channels: [
      {
        channelId: GROUP,
        mode: "ops",
        allowedRoles: ["admin"],
        requireMention: true,
      },
    ],
    surface,
    modelRunner: {
      runTurn: async (req) => {
        modelInputs.push(req.userMessage)
        expect(req.tools).toEqual([])
        if (modelReply instanceof Error) throw modelReply
        return { text: modelReply, toolCallsMade: [] }
      },
    },
    now: () => clock,
  })
  const intake = await createIntake({
    engine,
    surface,
    channelIds: [GROUP],
    now: () => clock,
    submit: async (input, beforeCard) => {
      if (failSave) throw new Error("notion down")
      submitted.push(input)
      await beforeCard()
      return { duplicate: false, proposalId: "p" }
    },
  })
  engine.registerMessageInterceptor(intake.handle)
  return intake
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "intake-"))
  sent = []
  submitted = []
  modelInputs = []
  modelReply = new Error("model must not be needed")
  clock = Date.UTC(2026, 11, 22, 17)
  failSave = false
  await openEngine()
})
afterEach(async () => {
  await engine.stop()
  rmSync(dir, { recursive: true, force: true })
})

const START = "Courage, I'd like to get involved with Less Lonely"

describe("get involved chat", () => {
  test("host: asks every question, saves nothing before a yes, then sends every answer", async () => {
    expect((await send(START)).last).toContain("What's your name?")
    expect((await send("My name is Sam Lee")).last).toContain(
      "Nice to meet you, Sam Lee!"
    )
    expect((await send("1")).last).toContain("What's your gathering called?")
    expect((await send("Soup Sunday")).last).toContain("Tell me about it")
    await send("Free soup for anyone new to the city")
    expect((await send("instagram.com/soupsunday")).last).toContain(
      "Which days"
    )
    expect((await send("weekends")).last).toContain("Got it: Weekend.")
    await send("afternoon and evening")
    expect((await send("4")).last).toContain("Got it: Every week.")
    await send("no")
    await send("sam@example.com")
    const summary = (await send("skip")).last
    for (const part of [
      "Sam Lee",
      "Soup Sunday",
      "https://instagram.com/soupsunday",
      "Weekend",
      "Afternoon, Evening",
      "Every week",
      "sam@example.com",
    ]) {
      expect(summary).toContain(part)
    }
    expect(summary).not.toContain("Can support")
    expect(submitted).toEqual([])

    expect((await send("yes")).last).toContain("reply within a week")
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({
      name: "Sam Lee",
      gatheringName: "Soup Sunday",
      involvementTypes: ["Become an organizer of a new gathering"],
      url: "https://instagram.com/soupsunday",
      email: "sam@example.com",
      phone: undefined,
      details: {
        about: "Free soup for anyone new to the city",
        days: ["Weekend"],
        timeOfDay: ["Afternoon", "Evening"],
        gatheringFrequency: "Every week",
        source: "WhatsApp",
      },
    })
    // Answers are wiped from the bot once sent, and later chatter is left alone.
    const rows = await engine.database.all<{
      draft_json: string
      status: string
    }>("SELECT draft_json, status FROM lesslonely_intake_drafts")
    expect(rows).toEqual([{ draft_json: "{}", status: "submitted" }])
    expect((await send("thanks!")).outcome).toMatchObject({ status: "ignored" })
    expect(modelInputs).toEqual([])
  })

  test("supporter: skips the gathering questions", async () => {
    await sendAll(START, "Ana", "3")
    expect(sent.at(-1)).toContain("How often could you support")
    const summary = await sendAll(
      "2",
      "skip",
      "ana@example.com",
      "+1 416 555 0100"
    )
    expect(summary).not.toContain("Gathering:")
    await send("Yes please")
    expect(submitted[0]).toMatchObject({
      phone: "+1 416 555 0100",
      details: { supportFrequency: "Once a month", days: [] },
    })
  })

  test("bad answers are asked again; back and change work", async () => {
    await sendAll(START, "Ana", "3", "2", "skip")
    expect((await send("ana at example")).last).toContain(
      "doesn't look like an email"
    )
    expect((await send("skip")).last).toContain("I do need this one")
    expect((await send("back")).last).toContain("Anything else")
    await sendAll("Love soup", "ana@example.com", "skip")
    expect((await send("no")).last).toContain("Nothing sent yet")
    expect((await send("change my email")).last).toContain("best email")
    expect((await send("new@example.com")).last).toContain("new@example.com")
    // Changing the role asks only what is now missing.
    await send("change getting involved")
    expect((await send("2, 3")).last).toContain("What's your gathering called?")
    expect(submitted).toEqual([])
  })

  test("loose wording and side questions use the model, contact details never do", async () => {
    modelReply = '{"choices":[1,3],"isAnswer":true,"reply":""}'
    await sendAll(START, "Ana")
    expect(
      (await send("I'd start something and also help others out")).last
    ).toContain("Got it: Become an organizer of a new gathering, Step up")
    modelReply =
      '{"choices":[],"isAnswer":false,"reply":"An organizer can answer that."}'
    expect((await send("do you cover costs?")).last).toMatch(
      /An organizer can answer that\.[\s\S]*called\?/
    )
    modelReply =
      '{"choices":[9],"isAnswer":false,"reply":"See https://evil.example"}'
    await sendAll("skip", "Board games", "skip")
    expect((await send("whenever")).last).toContain(
      "Sorry, I didn't catch that."
    )
    modelReply = new Error("down")
    expect((await send("whenever")).last).toContain("Which days")
    const before = modelInputs.length
    await sendAll(
      "all",
      "3",
      "1",
      "1",
      "skip",
      "is ana@example.com ok?",
      "can I use 416 555 0100?"
    )
    expect(modelInputs.length).toBe(before)
    expect(modelInputs.join()).not.toContain("example.com")
  })

  test("a failed save keeps the answers and a second yes sends them", async () => {
    await sendAll(START, "Ana", "3", "2", "skip", "ana@example.com", "skip")
    failSave = true
    expect((await send("yes")).last).toContain("Your answers are safe")
    failSave = false
    await send("yes")
    expect(submitted).toHaveLength(1)
  })

  test("drafts survive a restart, and a quiet group chat is not swallowed", async () => {
    await sendAll(START, "Ana")
    await engine.stop()
    await openEngine()
    clock += 45 * 60_000
    expect((await send("lunch anyone?")).outcome).toMatchObject({
      status: "ignored",
    })
    const { last } = await send("Courage, continue")
    expect(last).toContain("Welcome back")
    expect(last).toContain("How would you like to get involved?")
    clock += 8 * 24 * 60 * 60_000
    expect((await send(START)).last).toContain("What's your name?")
  })

  test("other people, replies to other people and other requests are left alone", async () => {
    expect((await send("I'd like to get involved")).outcome).toMatchObject({
      status: "ignored",
    })
    await sendAll(START, "Ana")
    const count = sent.length
    await send("1", { senderAliases: ["wa:lid:222@lid"] })
    await send("haha yes", { targetMessageId: "someone", quotedBot: false })
    expect(sent.length).toBe(count)
    // The same person seen under a second ID as well keeps their draft.
    expect(
      (await send("3", { senderAliases: ["phone:1", "wa:lid:111@lid"] })).last
    ).toContain("How often could you support")
    for (const text of [
      "Courage, who wants to get involved this week?",
      "Courage, how many people joined?",
    ]) {
      expect(
        (await send(text, { senderAliases: ["wa:lid:333@lid"] })).outcome
      ).toMatchObject({ status: "ignored" })
    }
  })

  test("a crisis message gets the fixed reply and is not stored", async () => {
    await sendAll(START, "Ana", "1", "skip")
    expect((await send("honestly I want to die")).last).toContain("9-8-8")
    const row = await engine.database.get<{ draft_json: string }>(
      "SELECT draft_json FROM lesslonely_intake_drafts"
    )
    expect(row!.draft_json).not.toContain("die")
    expect(
      (await send("A peer support circle for people touched by suicide")).last
    ).toContain("Is there a link")
    expect(modelInputs).toEqual([])
  })

  test("cancel deletes the answers; three sign-ups a day is the limit", async () => {
    await sendAll(START, "Ana", "cancel")
    expect(
      await engine.database.get(
        "SELECT draft_json, status FROM lesslonely_intake_drafts"
      )
    ).toEqual({ draft_json: "{}", status: "cancelled" })
    for (let i = 0; i < 3; i += 1)
      await sendAll(
        START,
        "Ana",
        "3",
        "2",
        "skip",
        "a@example.com",
        "skip",
        "yes"
      )
    expect(submitted).toHaveLength(3)
    expect((await send(START)).last).toContain("Try again tomorrow")
  })

  test("a pasted secret never reaches the chat flow", async () => {
    await sendAll(START, "Ana", "1", "skip")
    const count = sent.length
    await send(`ntn_${"a1".repeat(20)}`)
    expect(sent.length).toBe(count)
  })
})

test("parseChoice", () => {
  const days = ["Weekday", "Weekend", "Rotating"]
  expect(parseChoice("1 3", days, true)).toEqual(["Weekday", "Rotating"])
  expect(parseChoice("Weekends & rotating", days, true)).toEqual([
    "Weekend",
    "Rotating",
  ])
  expect(parseChoice("all of them", days, true)).toEqual(days)
  for (const bad of ["4", "0", "both", "maybe weekends", ""])
    expect(parseChoice(bad, days, true)).toBeNull()
  expect(parseChoice("1, 2", days, false)).toBeNull()
})

test("intake refuses to start against the live sign-ups database", async () => {
  const load = loadPlugins({
    entries: [
      {
        module: join(import.meta.dir, "../src/plugin.ts"),
        config: {
          kanbanEnabled: false,
          opsChannelId: GROUP,
          vibeCheckWriteMode: "full",
          intake: { enabled: true, channelIds: [GROUP] },
        },
      },
    ],
    engine,
    surface,
    env: { NOTION_VIBE_CHECK_API_KEY: "test" },
  })
  await expect(load).rejects.toThrow(/sandbox/)
})
