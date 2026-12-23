import { GET_INVOLVED_FORM_SUBMISSIONS } from "@lesslonely/notion/contract"
import { readSupporter, submissionId } from "./tally.ts"
import {
  hasVolunteer,
  AmbiguousVolunteerError,
  linkOrCreateVolunteer,
  readInvitation,
  markInvitationSent,
  markInvitationFailed,
} from "@lesslonely/notion"
import { invitationDecision } from "./invitation-policy.ts"
import { sendTemplate } from "./resend.ts"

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

const pendingInvitations = new Map<string, Promise<number>>()
export function handleInvitation(
  id: string,
  env: NodeJS.ProcessEnv,
  scheduledSource?: boolean
) {
  // Serialize a webhook and sweep for the same page, then read fresh state.
  // Separate instances share the same Resend idempotency key.
  const previous = pendingInvitations.get(id)
  const work = (previous ?? Promise.resolve())
    .then(() => processPage(id, env, scheduledSource))
    .finally(() => {
      if (pendingInvitations.get(id) === work) pendingInvitations.delete(id)
    })
  pendingInvitations.set(id, work)
  return work
}
async function processPage(
  id: string,
  env: NodeJS.ProcessEnv,
  scheduledSource?: boolean
) {
  const token = env.NOTION_TOKEN
  const apiKey = env.RESEND_API_KEY
  if (!token) return 503
  let stage = "read submission"
  try {
    const row = await readInvitation(id, token)
    if (
      !row ||
      (scheduledSource !== undefined && row.volunteer !== scheduledSource)
    )
      return 204
    const tallyId = submissionId(row.tallyUrl)
    const { labels } = GET_INVOLVED_FORM_SUBMISSIONS
    if (
      scheduledSource === undefined &&
      !row.volunteer &&
      row.status === labels.passed &&
      row.isSupporter()
    ) {
      if (!tallyId) return 204
      if (!env.TALLY_API_KEY) return 503
      stage = "import volunteer"
      await importVolunteer(id, token, tallyId, env.TALLY_API_KEY)
      return 204
    }
    const decision = invitationDecision(row)
    if (decision === "skip") return 204
    stage = "send invitation"
    const failure =
      decision === "missing"
        ? "Missing email address."
        : decision === "invalid"
          ? "Invalid email address."
          : !apiKey
            ? "Resend API key is missing."
            : await sendInvitation(
                apiKey,
                row.email!,
                row.name,
                id,
                row.volunteer
              )
    if (failure === "concurrent") return 503
    if (failure) {
      stage = "record invitation failure"
      await markInvitationFailed(id, token, failure, row.volunteer)
      return 204
    }
    stage = "record invitation"
    await markInvitationSent(id, token, row.volunteer, new Date().toISOString())
    return 204
  } catch (error) {
    if (error instanceof AmbiguousVolunteerError) {
      console.error(
        "Multiple volunteers match this submission. Review email and phone.",
        id
      )
      return 502
    }
    console.error("Invitation processing failed", stage, id)
    return 502
  }
}

function sendInvitation(
  apiKey: string,
  email: string,
  respondentName: string,
  id: string,
  volunteer: boolean
) {
  return sendTemplate(
    apiKey,
    email,
    {
      id: volunteer
        ? "volunteers-group-invitation"
        : "get-involved-invitation-1",
      variables: { respondentName },
    },
    volunteer ? `volunteer-invitation/${id}` : `invitation/${id}`,
    [
      {
        name: volunteer ? "volunteer_invitation" : "get_involved_invitation",
        value: id,
      },
    ]
  ).catch(
    () => "Resend request failed or timed out. Check delivery before retrying."
  )
}
