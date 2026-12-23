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

export async function readInvitation(id: string, token: string) {
  const raw: unknown = await (await request(`pages/${id}`, token)).json()
  return parseInvitation(raw)
}

function parseInvitation(raw: unknown) {
  const { parent } = create(raw, type({ parent: type({}) }))
  if (
    !("data_source_id" in parent) ||
    (parent.data_source_id !== VOLUNTEERS.sourceId &&
      parent.data_source_id !== GET_INVOLVED_FORM_SUBMISSIONS.sourceId)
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
  const volunteer = parent.data_source_id === VOLUNTEERS.sourceId
  const fields = GET_INVOLVED_FORM_SUBMISSIONS.fields
  const v = VOLUNTEERS.fields
  return {
    volunteer,
    name: create(field(fields.name), array(type({ plain_text: string() })))
      .map((t) => t.plain_text)
      .join("")
      .trim(),
    email: create(
      field(volunteer ? [v.email, "email"] : fields.email),
      nullable(string())
    )?.trim(),
    tallyUrl: volunteer
      ? null
      : create(field(fields.tallyUrl), nullable(string())),
    status: create(
      field(volunteer ? [v.status, "status"] : fields.status),
      nullable(type({ name: string() }))
    )?.name,
    sentAt:
      create(
        field(volunteer ? [v.sentAt, "date"] : fields.sentAt),
        nullable(type({ start: string() }))
      )?.start ?? null,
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

function invitationSource(volunteer: boolean) {
  const { fields, labels, sourceId } = GET_INVOLVED_FORM_SUBMISSIONS
  return volunteer
    ? VOLUNTEERS
    : {
        sourceId,
        labels,
        fields: {
          status: fields.status[0],
          sentAt: fields.sentAt[0],
          name: fields.name[0],
          email: fields.email[0],
        },
      }
}

export async function* invitationCandidates(token: string, volunteer: boolean) {
  const { sourceId, fields, labels } = invitationSource(volunteer)
  const tally = GET_INVOLVED_FORM_SUBMISSIONS.fields.tallyUrl[0]
  const projection = new URLSearchParams()
  for (const key of [
    fields.status,
    fields.sentAt,
    fields.name,
    fields.email,
    ...(volunteer ? [] : [tally]),
  ])
    projection.append("filter_properties", decodeURIComponent(key))
  const and = [
    { property: fields.status, status: { equals: labels.initial } },
    { property: fields.sentAt, date: { is_empty: true } },
    { property: fields.name, title: { is_not_empty: true } },
    ...(volunteer
      ? []
      : [{ property: tally, url: { contains: "/forms/o9bVDx/submissions/" } }]),
  ]
  let cursor: string | null = null
  do {
    const response = await request(
      `data_sources/${sourceId}/query?${projection}`,
      token,
      "POST",
      { filter: { and }, page_size: 100, start_cursor: cursor ?? undefined }
    )
    const batch = create(
      await response.json(),
      type({
        results: array(type({ id: string() })),
        next_cursor: nullable(string()),
      })
    )
    for (const item of batch.results) {
      const row = parseInvitation(item)
      if (row && row.volunteer === volunteer) yield { id: item.id, row }
    }
    cursor = batch.next_cursor
  } while (cursor)
}

export async function markInvitationSent(
  id: string,
  token: string,
  volunteer: boolean,
  start: string
) {
  const { fields, labels } = invitationSource(volunteer)
  await request(`pages/${id}`, token, "PATCH", {
    properties: {
      [fields.status]: { status: { name: labels.invited } },
      [fields.sentAt]: { date: { start } },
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

export class AmbiguousVolunteerError extends Error {}

function phoneKey(value?: string | null) {
  const compact = value?.replace(/[\s().-]/g, "")
  if (!compact || !/^\+?[1-9]\d{9,14}$/.test(compact)) return null
  if (/^\d{10}$/.test(compact)) return "1" + compact
  return compact.replace(/^\+/, "")
}

const volunteerPage = type({
  id: string(),
  properties: record(string(), type({ id: string() })),
})
const volunteerBatch = type({
  results: array(volunteerPage),
  has_more: boolean(),
  next_cursor: nullable(string()),
})

async function findVolunteer(
  token: string,
  person: { email: string; phone?: string }
) {
  const { fields, sourceId } = VOLUNTEERS
  // Notion returns only the title by default. Property IDs are already URL-encoded.
  const query = [fields.email, fields.phone, fields.source, fields.submission]
    .map((id) => "filter_properties=" + id)
    .join("&")
  const email = person.email.trim().toLowerCase()
  const phone = phoneKey(person.phone)
  let cursor: string | undefined
  let match
  do {
    const response = await request(
      `data_sources/${sourceId}/query?${query}`,
      token,
      "POST",
      { page_size: 100, start_cursor: cursor }
    )
    const batch = create(await response.json(), volunteerBatch)
    for (const row of batch.results) {
      const values = Object.values(row.properties)
      const field = (id: string) => values.find((p) => p.id === id)
      const candidateEmail = create(
        field(fields.email),
        type({ email: nullable(string()) })
      ).email
      const candidatePhone = create(
        field(fields.phone),
        type({ phone_number: nullable(string()) })
      ).phone_number
      if (
        !(email && candidateEmail?.trim().toLowerCase() === email) &&
        !(phone && phoneKey(candidatePhone) === phone)
      )
        continue
      if (match && match.id !== row.id) throw new AmbiguousVolunteerError()
      const { relation, has_more } = create(
        field(fields.submission),
        type({ relation: array(type({ id: string() })), has_more: boolean() })
      )
      if (has_more) throw new Error("Incomplete volunteer relations")
      const { multi_select } = create(
        field(fields.source),
        type({ multi_select: array(type({ name: string() })) })
      )
      match = {
        id: row.id,
        links: relation.map(({ id }) => ({ id })),
        sources: multi_select.map(({ name }) => ({ name })),
      }
    }
    if (!batch.has_more) break
    if (!batch.next_cursor) throw new Error("Incomplete volunteer query")
    cursor = batch.next_cursor
  } while (cursor)
  return match
}

export async function linkOrCreateVolunteer(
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
  const existing = await findVolunteer(token, person)
  if (existing) {
    if (existing.links.some((link) => link.id === id)) return
    if (!existing.sources.some((source) => source.name === labels.source))
      existing.sources.push({ name: labels.source })
    await request(`pages/${existing.id}`, token, "PATCH", {
      properties: {
        [fields.submission]: { relation: [...existing.links, { id }] },
        [fields.source]: { multi_select: existing.sources },
      },
    })
    return
  }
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

export async function markInvitationFailed(
  id: string,
  token: string,
  reason: string,
  volunteer: boolean
) {
  const { fields, labels } = invitationSource(volunteer)
  await request(`pages/${id}`, token, "PATCH", {
    properties: { [fields.status]: { status: { name: labels.failed } } },
  })
  await request("comments", token, "POST", {
    parent: { page_id: id },
    rich_text: [
      {
        text: {
          content: `Status — ${labels.failed}. Invitation email: ${reason.slice(0, 1500)}`,
        },
      },
    ],
  })
}
