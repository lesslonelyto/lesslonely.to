import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentEngine } from "@agent-engine/core"
import { checkLink, type LinkCheck } from "../src/link-check.ts"
import type { GetInvolvedSubmission } from "../src/notion-client.ts"
import { createSignUpQueue } from "../src/sign-up-queue.ts"

const GROUP = "ops@g.us"
const DAY = 24 * 60 * 60_000
let dir: string
let engine: AgentEngine
let queue: Awaited<ReturnType<typeof createSignUpQueue>>
let sent: { text: string; quote?: string }[]
let reactions: string[]
let polls: { question: string; options: readonly string[] }[]
let rows: GetInvolvedSubmission[]
let modelInputs: string[]
let modelReply: (input: string) => string
let linkState: LinkCheck
let clock: number
let seq = 0

const surface: any = {
  kind: "whatsapp",
  sendMessage: async (m: { text: string; quoteMessageId?: string }) => (
    sent.push({ text: m.text, quote: m.quoteMessageId }),
    { messageId: `out_${sent.length}` }
  ),
  sendPoll: async (p: { question: string; options: string[] }) => (
    polls.push(p),
    { messageId: `poll_${polls.length}` }
  ),
  sendReaction: async (r: { targetMessageId: string; emoji: string }) => {
    reactions.push(`${r.targetMessageId}:${r.emoji}`)
  },
}

const signUp = (
  n: number,
  extra: Partial<GetInvolvedSubmission> = {}
): GetInvolvedSubmission => ({
  notionId: `page-${n}`,
  notionUrl: `https://notion.test/page-${n}`,
  respondentName: `Person ${n}`,
  status: "Pending",
  involvementTypes: ["Become an organizer of a new gathering"],
  gatheringName: `Gathering ${n}`,
  url: "https://example.com/g",
  contact: "",
  contactEmail: `person${n}@example.com`,
  contactPhone: null,
  lastEditedTime: "v1",
  createdTime: new Date(clock + n * 1000).toISOString(),
  details: { about: "Free soup for newcomers" },
  ...extra,
})

const say = async (
  text: string,
  sender = "wa:lid:111@lid",
  replyTo?: string
) => {
  seq += 1
  return engine.handleEvent({
    eventId: `e${seq}`,
    surface: "whatsapp",
    kind: "message",
    channelId: GROUP,
    isDirectMessage: false,
    conversationKey: GROUP,
    senderAliases: [sender],
    messageId: `m${seq}`,
    text,
    mentionedBot: /^courage\b/i.test(text),
    ...(replyTo ? { quotedBot: true, targetMessageId: replyTo } : {}),
    timestamp: clock,
  })
}
const prepareAll = async () => {
  for (let i = 0; i < 4; i += 1) await queue.prepare()
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "queue-"))
  sent = []
  reactions = []
  polls = []
  modelInputs = []
  modelReply = () =>
    JSON.stringify({ summary: "Free soup.", concerns: [], spam: false })
  linkState = { state: "opens", title: "Soup" }
  clock = Date.UTC(2026, 11, 22, 17)
  // Signed up an hour before the queue was switched on.
  rows = Array.from({ length: 15 }, (_, i) =>
    signUp(i + 1, {
      createdTime: new Date(clock - 3_600_000 + i * 1000).toISOString(),
    })
  )
  engine = await AgentEngine.open({
    databasePath: join(dir, "t.sqlite"),
    botName: "Courage",
    channels: [
      {
        channelId: GROUP,
        mode: "ops",
        allowedRoles: ["organizer"],
        requireMention: true,
      },
    ],
    surface,
    modelRunner: {
      runTurn: async (req) => {
        expect(req.tools).toEqual([])
        if (req.systemPrompt.includes("intent"))
          return {
            text: JSON.stringify({ intent: intents[req.userMessage] }),
            toolCallsMade: [],
          }
        modelInputs.push(req.userMessage)
        return { text: modelReply(req.userMessage), toolCallsMade: [] }
      },
    },
    now: () => clock,
  })
  await engine.identities.upsertPerson({
    id: "org",
    displayName: "Org",
    roles: ["organizer"],
    aliases: ["wa:lid:111@lid"],
  })
  queue = await createSignUpQueue({
    engine,
    surface,
    channelId: GROUP,
    signUps: {
      listGetInvolvedSubmissions: async () => rows,
      getInvolvedUrl: async () => "https://notion.test/all",
    },
    calendar: {
      listEvents: async () => [],
      listHosts: async () => [],
      listSeries: async () => [{ name: "Gathering 2!" }] as any,
    },
    check: async () => linkState,
    now: () => clock,
  })
  engine.registerMessageInterceptor(queue.handle)
})
afterEach(async () => {
  await engine.stop()
  rmSync(dir, { recursive: true, force: true })
})

test("turning it on never floods the group with people who were already waiting", async () => {
  modelReply = (input) =>
    input.includes("Gathering 3") && !input.includes("Gathering 13")
      ? '{"summary":"Paid course.","concerns":["Costs money"],"spam":false}'
      : input.includes("Gathering 4")
        ? '{"summary":"Ad.","concerns":[],"spam":true}'
        : '{"summary":"Free soup.","concerns":[],"spam":false}'
  await prepareAll()
  expect(sent).toEqual([])
  expect(polls).toEqual([])
  expect(modelInputs).toHaveLength(15)

  const brief = await queue.briefSection()
  expect(brief).toContain("*Sign-ups waiting: 15*")
  expect(brief).toContain("13 look ready · 1 needs a look · 1 could be spam")
  expect(brief).toContain("https://notion.test/all")
  expect(brief).not.toContain("waited")

  await prepareAll()
  expect(modelInputs).toHaveLength(15)

  clock += 5 * DAY + 60_000
  expect(await queue.briefSection()).toContain(
    "15 people have waited 5 days or more"
  )
})

test("next shows one person at a time, oldest first, then points back to who is left", async () => {
  rows = rows.slice(0, 2).reverse()
  await say("Courage, next")
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain("*Person 1* wants to start a gathering")
  expect(sent[0]!.text).toContain("1 of 2 waiting")
  expect(polls[0]!.options).toEqual([
    "Mark Vibe Passed",
    "Mark Vibe Failed",
    "Skip for now",
  ])
  await say("Courage next")
  expect(sent[1]!.text).toContain("*Person 2*")
  expect(sent[1]!.text).toContain("already on our calendar")
  await say("Courage, next")
  expect(sent[2]).toMatchObject({ quote: "out_1" })
  expect(sent[2]!.text).toContain("2 people are still waiting")

  rows = []
  await say("Courage, next")
  expect(sent[3]!.text).toContain("All caught up")
})

test("contact details never reach the group or the model", async () => {
  rows = [
    signUp(1, {
      contactPhone: "+1 416 555 0100",
      details: { about: "Text me at 416-555-0100 or person1@example.com" },
    }),
  ]
  await say("Courage, next")
  expect(modelInputs[0]).toContain("[phone]")
  expect(modelInputs[0]).not.toMatch(/555|person1@/)
  expect(sent[0]!.text).not.toMatch(/555|person1@/)
  modelReply = () => "not json"
  rows = [{ ...rows[0]!, lastEditedTime: "v2" }]
  clock += 2 * DAY
  await say("Courage, next")
  expect(sent[1]!.text).toContain("Needs a look")
  expect(sent[1]!.text).not.toMatch(/555|person1@/)
})

test("flags a dead link, a missing link and someone who was turned down before", async () => {
  linkState = { state: "broken" }
  rows = [
    signUp(1),
    signUp(2, { status: "Vibe Failed", contactEmail: "PERSON1@example.com" }),
  ]
  await say("Courage, next")
  expect(sent[0]!.text).toContain("The link doesn't open")
  expect(sent[0]!.text).toContain("1 other sign-up (Vibe Failed)")
  rows = [
    signUp(3, {
      url: null,
      involvementTypes: ["Have my existing gathering listed"],
    }),
  ]
  await say("Courage, next")
  expect(sent[1]!.text).toContain("gave no link")
})

const intents: Record<string, string> = {
  "is this one done?": "decision",
  approve: "decision",
  status: "decision",
  "I will let someone else decide": "hand_back",
}
const reply = (text: string, to: string) => say(text, "wa:lid:111@lid", to)

test("each new sign-up gets one short line; more opens it; a decision ticks it off", async () => {
  linkState = { state: "broken" }
  rows = [signUp(20), signUp(21, { url: null })]
  await prepareAll()
  expect(polls).toEqual([])
  expect(sent.map((m) => m.text)).toEqual([
    "👋 *Person 20* wants to start a gathering: *Gathering 20*\n👀 Needs a look: The link doesn't open · reply *more* to open",
    "👋 *Person 21* wants to start a gathering: *Gathering 21*\n🟢 Looks ready · reply *more* to open",
  ])

  await reply("more", "out_1")
  expect(sent[2]).toMatchObject({ quote: "out_1" })
  expect(sent[2]!.text).toContain("Everything they shared")
  expect(polls).toHaveLength(1)
  await reply("More!", "out_1")
  expect(sent[3]).toMatchObject({ quote: "out_3" })
  expect(sent[3]!.text).toContain("already open here (Org is on it)")
  expect(reactions).toEqual(["out_1:⏳"])
  expect(polls).toHaveLength(1)

  // Notion's list can still say Pending for a moment.
  expect(await queue.markDecided("page-20", "Vibe Passed", "Org")).toBe(true)
  expect(reactions).toEqual(["out_1:⏳", "out_1:✅"])
  for (const ask of ["more", "is this one done?", "approve"]) {
    await reply(ask, "out_1")
    expect(sent.at(-1)!.text).toContain(
      "Already sorted. *Person 20* was marked *Vibe Passed* by Org on Tue, Dec 22"
    )
  }
  await say("Courage, more about person 20")
  expect(sent.at(-1)!.text).toContain("Already sorted")
  expect(polls).toHaveLength(1)

  rows = [{ ...rows[0]!, status: "Vibe Passed" }, rows[1]!]
  clock += 3 * 60 * 60_000
  await prepareAll()
  expect(reactions).toHaveLength(2)
})

test("a decision made in Notion ticks the line, and going back to Pending clears it", async () => {
  rows = [signUp(20)]
  await prepareAll()
  rows = [{ ...rows[0]!, status: "Vibe Failed" }]
  await prepareAll()
  expect(reactions).toEqual(["out_1:❌"])
  await reply("status", "out_1")
  expect(sent.at(-1)!.text).toContain("marked *Vibe Failed* in Notion")

  rows = [{ ...rows[0]!, status: "Pending" }]
  clock += 10 * 60_000
  await prepareAll()
  expect(reactions).toEqual(["out_1:❌", "out_1:"])
  expect(await queue.alreadyDone("page-20")).toBeNull()
})

test("handing a sign-up back takes the ⏳ off, and the next person picks up the same card", async () => {
  rows = [signUp(20)]
  await prepareAll()
  await reply("tell me more", "out_1")
  await reply("I will let someone else decide", "out_2")
  expect(sent.at(-1)!.text).toBe(
    "No problem. *Person 20* is still open for someone else."
  )
  expect(reactions).toEqual(["out_1:⏳", "out_1:"])
  await reply("more", "out_1")
  expect(sent.at(-1)!.text).toContain("Org is on it")
  expect(reactions.at(-1)).toBe("out_1:⏳")
  expect(polls).toHaveLength(1)
})

test("someone who was skipped can still be opened again", async () => {
  rows = [signUp(20)]
  await prepareAll()
  await reply("more", "out_1")
  await queue.skipped("page-20")
  expect(reactions).toEqual(["out_1:⏳", "out_1:"])
  await say("Courage, next")
  expect(sent.at(-1)!.text).toContain("You skipped 1 person")
  await reply("more", "out_1")
  expect(polls).toHaveLength(2)

  // Opened but never decided: the ⏳ comes off after two hours, once.
  clock += 2 * 60 * 60_000
  await prepareAll()
  expect(reactions.slice(2)).toEqual(["out_1:⏳", "out_1:"])
})

test("a sign-up the model couldn't read is read again when it is shown", async () => {
  rows = [signUp(1, { createdTime: new Date(clock - 3_600_000).toISOString() })]
  const works = modelReply
  modelReply = () => "down"
  await prepareAll()
  expect(modelInputs).toHaveLength(1)
  modelReply = works
  await say("Courage, next")
  expect(sent[0]!.text).toContain("Looks ready")
})

test("only organizers can open the queue", async () => {
  await say("Courage, next", "wa:lid:999@lid")
  expect(polls).toEqual([])
  expect(sent.some((m) => m.text.includes("Person"))).toBe(false)
})

test("link checks refuse private addresses, also after a redirect", async () => {
  const visited: string[] = []
  const fetchImpl = (async (url: string) => {
    visited.push(url)
    if (url.includes("hop"))
      return new Response(null, {
        status: 302,
        headers: { location: "http://inside.example.com/" },
      })
    if (url.includes("gone")) return new Response("", { status: 404 })
    if (url.includes("blocked")) return new Response("", { status: 403 })
    if (url.includes("insta"))
      return new Response("<title>Login • Instagram</title>")
    return new Response("<title>Soup &amp; Songs</title>")
  }) as unknown as typeof fetch
  const lookupImpl = async (host: string) => [
    { address: host.startsWith("inside") ? "10.0.0.5" : "93.184.216.34" },
  ]
  const run = (url: string) => checkLink(url, { fetchImpl, lookupImpl })
  expect(await run("https://example.com/ok")).toMatchObject({
    state: "opens",
    title: "Soup & Songs",
  })
  expect((await run("https://example.com/gone")).state).toBe("broken")
  expect((await run("https://example.com/blocked")).state).toBe("unknown")
  expect((await run("https://example.com/insta")).state).toBe("unknown")
  expect((await run("https://example.com/hop")).state).toBe("broken")
  expect((await run("http://127.0.0.1/")).state).toBe("broken")
  expect(visited.some((url) => url.includes("inside"))).toBe(false)
})
