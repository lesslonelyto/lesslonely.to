import {
  GET_INVOLVED_FORM_SUBMISSIONS,
  VOLUNTEERS,
} from "@lesslonely/notion/contract"
import type { readInvitation } from "@lesslonely/notion"
import { submissionId } from "./tally.ts"

export function invitationDecision(
  row: NonNullable<Awaited<ReturnType<typeof readInvitation>>>
) {
  const source = row.volunteer ? VOLUNTEERS : GET_INVOLVED_FORM_SUBMISSIONS
  if (
    row.status !== source.labels.initial ||
    row.sentAt !== null ||
    !row.name ||
    (!row.volunteer && !submissionId(row.tallyUrl))
  )
    return "skip"
  if (!row.email) return "missing"
  if (!/^[^\s<>,;@]+@[^\s<>,;@.]+(?:\.[^\s<>,;@.]+)+$/.test(row.email))
    return "invalid"
  return "send"
}
