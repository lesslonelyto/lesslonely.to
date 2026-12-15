import { createHmac, timingSafeEqual } from "node:crypto"
import {
  array,
  literal,
  pattern,
  string,
  type,
  unknown,
  validate,
} from "superstruct"

const tallyId = pattern(string(), /^[a-z0-9_-]{1,100}$/i)
const formResponse = type({
  eventType: literal("FORM_RESPONSE"),
  data: type({
    formId: tallyId,
    submissionId: tallyId,
    fields: array(type({ label: unknown(), type: string(), value: unknown() })),
  }),
})

export async function POST(request: Request) {
  const signingSecret = process.env.TALLY_WEBHOOK_SECRET
  const apiKey = process.env.RESEND_API_KEY

  if (!signingSecret || !apiKey) {
    return Response.json(
      { error: "Webhook is not configured" },
      { status: 503 }
    )
  }

  const signature = Buffer.from(request.headers.get("Tally-Signature") ?? "")
  if (signature.length !== 44) {
    return Response.json({ error: "Invalid signature" }, { status: 401 })
  }

  const body = Buffer.from(await request.arrayBuffer())
  const expected = Buffer.from(
    createHmac("sha256", signingSecret).update(body).digest("base64")
  )
  if (!timingSafeEqual(signature, expected)) {
    return Response.json({ error: "Invalid signature" }, { status: 401 })
  }

  let payload: unknown
  try {
    payload = JSON.parse(body.toString("utf8"))
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const [validationError, submission] = validate(payload, formResponse)
  if (validationError) {
    return Response.json({ error: "Invalid form submission" }, { status: 400 })
  }

  const { formId, submissionId, fields } = submission.data
  const nameFields = fields.filter((field) => field.label === "Name")
  const emailFields = fields.filter((field) => field.type === "INPUT_EMAIL")
  const [nameField] = nameFields
  const [emailField] = emailFields
  const respondentName =
    typeof nameField?.value === "string" ? nameField.value.trim() : ""
  const email =
    typeof emailField?.value === "string" ? emailField.value.trim() : ""

  if (nameFields.length !== 1 || !respondentName) {
    return Response.json(
      { error: "Expected one completed Name field" },
      { status: 422 }
    )
  }
  if (emailFields.length !== 1 || !/^[^\s<>,;@]+@[^\s<>,;@]+$/.test(email)) {
    return Response.json(
      { error: "Expected one valid Email field" },
      { status: 422 }
    )
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `get-involved-follow-up/${formId}/${submissionId}`,
      },
      body: JSON.stringify({
        to: [email],
        template: {
          id: "get-involved-follow-up",
          variables: { respondentName },
        },
      }),
      signal: AbortSignal.timeout(7_000),
    })
    if (response.ok) {
      return new Response(null, { status: 204 })
    }
    console.error("Resend rejected the get-involved follow-up", response.status)
  } catch {
    console.error("Could not reach Resend for the get-involved follow-up")
  }

  return Response.json(
    { error: "Follow-up email could not be sent" },
    { status: 502 }
  )
}
