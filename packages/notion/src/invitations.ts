import {
  array,
  boolean,
  nullable,
  string,
  type,
  record,
  unknown,
  create,
} from "superstruct"
import { INVITATION_SOURCE, NOTION_API_VERSION } from "./contract.ts"

const page = type({
  parent: type({ data_source_id: string() }),
  created_time: string(),
  in_trash: boolean(),
  properties: record(string(), type({ id: string(), type: string() })),
})

async function request(id: string, token: string, properties?: object) {
  const response = await fetch(`https://api.notion.com/v1/pages/${id}`, {
    method: properties ? "PATCH" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_API_VERSION,
      "Content-Type": "application/json",
    },
    body: properties ? JSON.stringify({ properties }) : undefined,
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error("Notion request failed")
  return response
}

export async function readSubmission(id: string, token: string) {
  const raw: unknown = await (await request(id, token)).json()
  const { parent } = create(raw, type({ parent: type({}) }))
  if (
    !("data_source_id" in parent) ||
    parent.data_source_id !== INVITATION_SOURCE.sourceId
  )
    return null
  const data = create(raw, page)
  if (data.in_trash) return null
  const values = Object.values(data.properties)
  function field([key, kind]: readonly [string, string]) {
    const property = values.find((p) => p.id === key)
    if (!property || property.type !== kind)
      throw new Error("Unexpected submission schema")
    return create(property, record(string(), unknown()))[kind]
  }
  const fields = INVITATION_SOURCE.fields
  return {
    createdAt: Date.parse(data.created_time),
    name: create(field(fields.name), array(type({ plain_text: string() })))
      .map((t) => t.plain_text)
      .join("")
      .trim(),
    email: create(field(fields.email), nullable(string()))?.trim(),
    url: create(field(fields.url), nullable(string())),
    status: create(field(fields.status), nullable(type({ name: string() })))
      ?.name,
    sentAt: field(fields.sentAt),
  }
}

export async function markInvitationSent(id: string, token: string) {
  const { status, sentAt } = INVITATION_SOURCE.fields
  await request(id, token, {
    [status[0]]: { status: { name: "Invitation Sent" } },
    [sentAt[0]]: { date: { start: new Date().toISOString() } },
  })
}
