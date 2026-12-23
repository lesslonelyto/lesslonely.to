import { Resend } from "resend"

export async function sendTemplate(
  apiKey: string,
  to: string,
  template: { id: string; variables: Record<string, string> },
  idempotencyKey: string,
  tags: { name: string; value: string }[]
) {
  const { error, data } = await new Resend(apiKey).emails.send(
    { to: [to], template, tags },
    { idempotencyKey, signal: AbortSignal.timeout(7000) }
  )
  if (error?.name === "concurrent_idempotent_requests") return "concurrent"
  if (error)
    return `Resend ${error.name}: ${error.message || "send failed"}`.replaceAll(
      apiKey,
      "[redacted]"
    )
  return data?.id
    ? null
    : "No message ID returned by Resend. Check delivery before retrying."
}
