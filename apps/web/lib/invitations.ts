import { createHmac, timingSafeEqual } from "node:crypto"
import { readSubmission, markInvitationSent } from "@lesslonely/notion"
import { INVITATION_SOURCE } from "@lesslonely/notion/contract"
import {
  is,
  type,
  string,
  literal,
  enums,
  pattern,
  optional,
} from "superstruct"
import { sendInvitation } from "./resend.ts"

const eventSchema = type({
  type: enums(["page.created", "page.properties_updated"]),
  entity: type({
    type: literal("page"),
    id: pattern(string(), /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i),
  }),
  data: optional(
    type({ parent: optional(type({ data_source_id: optional(string()) })) })
  ),
})

function isSubmissionUrl(value: string | null) {
  if (!value || !URL.canParse(value)) return false
  const url = new URL(value)
  return (
    url.origin === "https://tally.so" &&
    !url.username &&
    !url.password &&
    /^\/forms\/o9bVDx\/submissions\/[a-zA-Z0-9_-]+\/preview\/?$/.test(
      url.pathname
    )
  )
}

const reply = (status: number) => new Response(null, { status })

export async function handleInvitationEvent(
  request: Request,
  env: NodeJS.ProcessEnv
) {
  const secret = env.NOTION_WEBHOOK_SECRET
  if (!secret) return reply(503)
  const body = Buffer.from(await request.arrayBuffer())
  const signature = Buffer.from(request.headers.get("X-Notion-Signature") ?? "")
  const expected = Buffer.from(
    "sha256=" + createHmac("sha256", secret).update(body).digest("hex")
  )
  if (
    signature.length !== expected.length ||
    !timingSafeEqual(signature, expected)
  )
    return reply(401)
  let event: unknown
  try {
    event = JSON.parse(body.toString())
  } catch {
    return reply(400)
  }
  if (!is(event, eventSchema)) return reply(204)
  const source = event.data?.parent?.data_source_id
  if (source && source !== INVITATION_SOURCE.sourceId) return reply(204)
  const token = env.NOTION_TOKEN
  const apiKey = env.RESEND_API_KEY
  const cutoff = Date.parse(env.INVITATIONS_START_AT ?? "")
  if (!token || !apiKey || !Number.isFinite(cutoff)) return reply(503)
  const id = event.entity.id
  let stage = "read submission"
  try {
    const row = await readSubmission(id, token)
    if (
      !row ||
      !(row.createdAt >= cutoff) ||
      row.status !== "Not Contacted" ||
      row.sentAt !== null ||
      !row.name ||
      !row.email ||
      !/^[^\s<>,;@]+@[^\s<>,;@]+$/.test(row.email) ||
      !isSubmissionUrl(row.url)
    )
      return reply(204)
    stage = "send invitation"
    await sendInvitation(apiKey, row.email, row.name, `invitation/${id}`)
    stage = "record invitation"
    await markInvitationSent(id, token)
    return reply(204)
  } catch {
    console.error("Invitation failed", stage, id)
    return reply(502)
  }
}
