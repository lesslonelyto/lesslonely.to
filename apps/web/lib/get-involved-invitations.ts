import { GET_INVOLVED_FORM_SUBMISSIONS } from "@lesslonely/notion/contract"
import { readSupporter, submissionId } from "./tally.ts"
import {
  hasVolunteer,
  AmbiguousVolunteerError,
  linkOrCreateVolunteer,
  readSubmission,
  markInvitationSent,
  markInvitationFailed,
} from "@lesslonely/notion"
import { sendTemplate } from "./resend.ts"

const imports = new Map<string, Promise<void>>()

async function importVolunteer(
  id: string,
  token: string,
  tallyId: string,
  key: string
) {
  if (await hasVolunteer(id, token)) return
  const supporter = await readSupporter(tallyId, key)
  await linkOrCreateVolunteer(id, token, supporter)
}

export async function handleGetInvolvedSubmission(
  id: string,
  env: NodeJS.ProcessEnv
) {
  const token = env.NOTION_TOKEN
  const apiKey = env.RESEND_API_KEY
  if (!token) return 503
  let stage = "read submission"
  try {
    const row = await readSubmission(id, token)
    if (!row) return 204
    const tallyId = submissionId(row.tallyUrl)
    const { labels } = GET_INVOLVED_FORM_SUBMISSIONS
    if (row.status === labels.passed && row.isSupporter()) {
      if (!tallyId) return 204
      if (!env.TALLY_API_KEY) return 503
      stage = "import volunteer"
      let pending = imports.get(id)
      if (!pending) {
        pending = importVolunteer(
          id,
          token,
          tallyId,
          env.TALLY_API_KEY
        ).finally(() => imports.delete(id))
        imports.set(id, pending)
      }
      await pending
      return 204
    }
    if (
      row.status !== labels.initial ||
      row.sentAt !== null ||
      !row.name ||
      !row.email ||
      !/^[^\s<>,;@]+@[^\s<>,;@]+$/.test(row.email) ||
      !tallyId
    )
      return 204
    stage = "record invitation failure"
    if (!apiKey) {
      await markInvitationFailed(id, token, "Resend API key is missing.")
      return 204
    }
    const failure = await sendInvitation(apiKey, row.email, row.name, id)
    if (failure) {
      await markInvitationFailed(id, token, failure)
      return 204
    }
    stage = "record invitation"
    await markInvitationSent(id, token)
    return 204
  } catch (error) {
    if (error instanceof AmbiguousVolunteerError) {
      console.error(
        "Multiple volunteers match this submission. Review email and phone.",
        id
      )
      return 502
    }
    console.error("Get Involved webhook failed", stage, id)
    return 502
  }
}

function sendInvitation(
  apiKey: string,
  email: string,
  respondentName: string,
  id: string
) {
  return sendTemplate(
    apiKey,
    email,
    { id: "get-involved-invitation-1", variables: { respondentName } },
    `invitation/${id}`,
    [{ name: "get_involved_invitation", value: id }]
  ).catch(
    () => "Resend request failed or timed out. Check delivery before retrying."
  )
}
