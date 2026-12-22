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
  sendReaction: async () => {},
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

const say = async (text: string, sender = "wa:lid:111@lid") => {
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
    timestamp: clock,
  })
}
const prepareAll = async () => {
  for (let i = 0; i < 4; i += 1) await queue.prepare()
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "queue-"))
  sent = []
  polls = []
  modelInputs = []
  modelReply = () =>
    JSON.stringify({ summary: "Free soup.", concerns: [], spam: false })
  linkState = { state: "opens", title: "Soup" }
  clock = Date.UTC(2026, 11, 22, 17)
  rows = Array.from({ length: 15 }, (_, i) => signUp(i + 1))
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

test("15 sign-ups at once post nothing, and the brief sums them up", async () => {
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

  expect(await queue.remaining("page-1")).toContain("1 still waiting")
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

test("a sign-up the model couldn't read is read again when it is shown", async () => {
  rows = [signUp(1)]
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
