import { Resend } from "resend"
import { markInvitationFailed, readInvitation } from "@lesslonely/notion"
import {
  VOLUNTEERS,
  GET_INVOLVED_FORM_SUBMISSIONS,
} from "@lesslonely/notion/contract"

export async function handleResendWebhook(
  request: Request,
  env: NodeJS.ProcessEnv
) {
  const {
    RESEND_WEBHOOK_SECRET: webhookSecret,
    RESEND_API_KEY,
    NOTION_TOKEN: token,
  } = env
  if (!webhookSecret || !RESEND_API_KEY || !token) return 503
  let event
  try {
    event = new Resend(RESEND_API_KEY).webhooks.verify({
      payload: await request.text(),
      webhookSecret,
      headers: {
        id: request.headers.get("svix-id") ?? "",
        timestamp: request.headers.get("svix-timestamp") ?? "",
        signature: request.headers.get("svix-signature") ?? "",
      },
    })
  } catch {
    return 401
  }
  if (
    event.type !== "email.bounced" &&
    event.type !== "email.failed" &&
    event.type !== "email.suppressed"
  )
    return 204
  const volunteer = !!event.data.tags?.volunteer_invitation
  const id =
    event.data.tags?.volunteer_invitation ??
    event.data.tags?.get_involved_invitation
  if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    return 204
  try {
    const row = await readInvitation(id, token)
    if (
      !row ||
      row.volunteer !== volunteer ||
      !row.email ||
      !event.data.to.some((to) => to.toLowerCase() === row.email?.toLowerCase())
    )
      return 204
    const { labels } = volunteer ? VOLUNTEERS : GET_INVOLVED_FORM_SUBMISSIONS
    // A fast failure can arrive before the sender finishes its Notion update.
    if (row.status === labels.initial) return 503
    if (
      !row.sentAt ||
      row.status !== labels.invited ||
      Date.parse(event.data.created_at) <
        Math.floor(Date.parse(row.sentAt) / 60000) * 60000
    )
      return 204
    const reason =
      event.type === "email.bounced"
        ? event.data.bounce.message
        : event.type === "email.failed"
          ? event.data.failed.reason
          : event.data.suppressed.message
    await markInvitationFailed(
      id,
      token,
      `${event.type} — ${reason}`,
      volunteer
    )
    return 204
  } catch {
    console.error("Invitation delivery update failed", id)
    return 502
  }
}
