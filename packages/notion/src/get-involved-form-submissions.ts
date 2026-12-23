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
import {
  GET_INVOLVED_FORM_SUBMISSIONS,
  NOTION_API_VERSION,
  VOLUNTEERS,
} from "./contract.ts"

const page = type({
  parent: type({ data_source_id: string() }),
  in_trash: boolean(),
  properties: record(string(), type({ id: string(), type: string() })),
})

async function request(
  path: string,
  token: string,
  method = "GET",
  body?: object
) {
  const response = await fetch(`https://api.notion.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_API_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error("Notion request failed")
  return response
}

export async function readSubmission(id: string, token: string) {
  const raw: unknown = await (await request(`pages/${id}`, token)).json()
  const { parent } = create(raw, type({ parent: type({}) }))
  if (
    !("data_source_id" in parent) ||
    parent.data_source_id !== GET_INVOLVED_FORM_SUBMISSIONS.sourceId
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
  const fields = GET_INVOLVED_FORM_SUBMISSIONS.fields
  return {
    name: create(field(fields.name), array(type({ plain_text: string() })))
      .map((t) => t.plain_text)
      .join("")
      .trim(),
    email: create(field(fields.email), nullable(string()))?.trim(),
    tallyUrl: create(field(fields.tallyUrl), nullable(string())),
    status: create(field(fields.status), nullable(type({ name: string() })))
      ?.name,
    sentAt: field(fields.sentAt),
    isSupporter() {
      return create(
        field(fields.involvement),
        array(type({ name: string() }))
      ).some(
        (option) =>
          option.name === GET_INVOLVED_FORM_SUBMISSIONS.labels.supporter
      )
    },
  }
}

export async function markInvitationSent(id: string, token: string) {
  const { status, sentAt } = GET_INVOLVED_FORM_SUBMISSIONS.fields
  await request(`pages/${id}`, token, "PATCH", {
    properties: {
      [status[0]]: {
        status: { name: GET_INVOLVED_FORM_SUBMISSIONS.labels.invited },
      },
      [sentAt[0]]: { date: { start: new Date().toISOString() } },
    },
  })
}

export async function hasVolunteer(id: string, token: string) {
  const response = await request(
    `data_sources/${VOLUNTEERS.sourceId}/query`,
    token,
    "POST",
    {
      page_size: 1,
      filter: {
        property: VOLUNTEERS.fields.submission,
        relation: { contains: id },
      },
    }
  )
  return (
    create(await response.json(), type({ results: array(unknown()) })).results
      .length > 0
  )
}

export async function createVolunteer(
  id: string,
  token: string,
  person: {
    name: string
    email: string
    phone?: string
    availability?: string
    notes?: string
  }
) {
  const { fields, labels, sourceId } = VOLUNTEERS
  if (
    person.availability &&
    !labels.availability.some((label) => label === person.availability)
  )
    throw new Error("Unknown availability")
  const text = (value: string) => ({ text: { content: value } })
  await request("pages", token, "POST", {
    parent: { type: "data_source_id", data_source_id: sourceId },
    properties: {
      [fields.name]: { title: [text(person.name)] },
      [fields.email]: { email: person.email },
      [fields.phone]: person.phone ? { phone_number: person.phone } : undefined,
      [fields.source]: { multi_select: [{ name: labels.source }] },
      [fields.status]: { status: { name: labels.initial } },
      [fields.submission]: { relation: [{ id }] },
      [fields.availability]: person.availability
        ? { select: { name: person.availability } }
        : undefined,
      [fields.notes]: person.notes
        ? { rich_text: person.notes.match(/[\s\S]{1,1000}/gu)?.map(text) }
        : undefined,
    },
  })
}
