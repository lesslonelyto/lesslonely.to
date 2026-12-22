import { Resend } from "resend"

export async function sendTemplate(
  apiKey: string,
  to: string,
  template: { id: string; variables: Record<string, string> },
  idempotencyKey: string
) {
  const { error, data } = await new Resend(apiKey).emails.send(
    { to: [to], template },
    { idempotencyKey, signal: AbortSignal.timeout(7000) }
  )
  if (error || !data?.id) throw new Error("Resend failed")
}
