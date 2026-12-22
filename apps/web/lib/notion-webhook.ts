import { createHmac, timingSafeEqual } from "node:crypto"
import { GET_INVOLVED_FORM_SUBMISSIONS } from "@lesslonely/notion/contract"
import {
  is,
  object,
  type,
  string,
  literal,
  enums,
  pattern,
  optional,
} from "superstruct"
import { handleGetInvolvedInvitation } from "./get-involved-invitations.ts"
import { handleNotionSubscription } from "./notion-subscription.ts"

const pageEvent = type({
  type: enums(["page.created", "page.properties_updated"]),
  entity: type({
    type: literal("page"),
    id: pattern(string(), /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i),
  }),
  data: optional(
    type({ parent: optional(type({ data_source_id: optional(string()) })) })
  ),
})

const setupKey = /^[a-f0-9]{64}$/
const subscription = object({
  verification_token: pattern(string(), /^secret_[A-Za-z0-9_-]{32,200}$/),
})
const reply = (status: number) => new Response(null, { status })

export async function handleNotionWebhookEvent(
  request: Request,
  pathKey: string,
  env: NodeJS.ProcessEnv
) {
  const secret = env.NOTION_WEBHOOK_SECRET
  // The subscription URL stays fixed. Once configured, only the signature authenticates events.
  if (!secret) {
    const expected = env.NOTION_WEBHOOK_SETUP_SECRET
    if (
      env.VERCEL_ENV !== "production" ||
      !expected ||
      !setupKey.test(expected) ||
      !setupKey.test(pathKey) ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(pathKey))
    )
      return reply(404)
    if (request.headers.has("X-Notion-Signature")) return reply(503)

    const payload: unknown = await request.json().catch(() => null)
    if (!is(payload, subscription)) return reply(400)
    return reply(
      await handleNotionSubscription(payload.verification_token, env)
    )
  }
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
  if (!is(event, pageEvent)) return reply(204)
  const source = event.data?.parent?.data_source_id
  if (source && source !== GET_INVOLVED_FORM_SUBMISSIONS.sourceId)
    return reply(204)

  return reply(await handleGetInvolvedInvitation(event.entity.id, env))
}
