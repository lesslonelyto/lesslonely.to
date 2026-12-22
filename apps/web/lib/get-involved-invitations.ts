import { readSubmission, markInvitationSent } from "@lesslonely/notion"
import { sendTemplate } from "./resend.ts"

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

export async function handleGetInvolvedInvitation(
  id: string,
  env: NodeJS.ProcessEnv
) {
  const token = env.NOTION_TOKEN
  const apiKey = env.RESEND_API_KEY
  if (!token || !apiKey) return 503
  let stage = "read submission"
  try {
    const row = await readSubmission(id, token)
    if (
      !row ||
      row.status !== "Not Contacted" ||
      row.sentAt !== null ||
      !row.name ||
      !row.email ||
      !/^[^\s<>,;@]+@[^\s<>,;@]+$/.test(row.email) ||
      !isSubmissionUrl(row.url)
    )
      return 204
    stage = "send invitation"
    await sendInvitation(apiKey, row.email, row.name, `invitation/${id}`)
    stage = "record invitation"
    await markInvitationSent(id, token)
    return 204
  } catch {
    console.error("Invitation failed", stage, id)
    return 502
  }
}

function sendInvitation(
  apiKey: string,
  email: string,
  respondentName: string,
  key: string
) {
  return sendTemplate(
    apiKey,
    email,
    { id: "get-involved-invitation-1", variables: { respondentName } },
    key
  )
}
