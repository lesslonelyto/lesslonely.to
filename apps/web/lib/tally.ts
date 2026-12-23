import { array, create, literal, string, type, unknown } from "superstruct"

export function submissionId(value: string | null) {
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  if (url.origin !== "https://tally.so" || url.username || url.password)
    return null
  return (
    /^\/forms\/o9bVDx\/submissions\/([a-zA-Z0-9_-]+)\/preview\/?$/.exec(
      url.pathname
    )?.[1] ?? null
  )
}

export async function readSupporter(id: string, key: string) {
  const response = await fetch(
    `https://api.tally.so/forms/o9bVDx/submissions/${id}`,
    {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    }
  )
  if (!response.ok) throw new Error("Tally lookup failed")
  const { submission } = create(
    await response.json(),
    type({
      submission: type({
        id: literal(id),
        formId: literal("o9bVDx"),
        isCompleted: literal(true),
        responses: array(type({ questionId: string(), answer: unknown() })),
      }),
    })
  )
  const answer = (question: string) =>
    submission.responses.find((r) => r.questionId === question)?.answer
  function text(question: string) {
    const value = answer(question)
    return value == null ? undefined : create(value, string()).trim()
  }
  const name = text("r0X1OX"),
    email = text("2b2yAM")
  if (!name || !email) throw new Error("Missing Tally contact")
  const frequency = answer("QxGW71")
  return {
    name,
    email,
    phone: text("lYOdQp"),
    notes: text("96ey7X"),
    availability:
      frequency == null ? undefined : create(frequency, array(string()))[0],
  }
}
