import { invitationCandidates } from "@lesslonely/notion"
import { invitationDecision } from "./invitation-policy.ts"
const token = process.env.NOTION_TOKEN
if (!token) throw new Error("Missing NOTION_TOKEN")
for (const volunteer of [false, true]) {
  const counts = { send: 0, missing: 0, invalid: 0, skip: 0 }
  for await (const { row } of invitationCandidates(token, volunteer))
    counts[invitationDecision(row)]++
  console.log(volunteer ? "Volunteers" : "Get Involved", counts)
}
