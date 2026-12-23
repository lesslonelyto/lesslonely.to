import { invitationCandidates } from "@lesslonely/notion"
import { setTimeout as delay } from "node:timers/promises"
import { handleInvitation } from "./get-involved-invitations.ts"
import { invitationDecision } from "./invitation-policy.ts"

export async function sweepInvitations(env: NodeJS.ProcessEnv) {
  if (!env.NOTION_TOKEN || !env.RESEND_API_KEY)
    throw new Error("Missing invitation credentials")
  let failed = false
  for (const volunteer of [false, true]) {
    try {
      const deadline = Date.now() + 40000
      for await (const { id, row } of invitationCandidates(
        env.NOTION_TOKEN,
        volunteer
      )) {
        if (Date.now() >= deadline) break
        if (invitationDecision(row) === "skip") continue
        if ((await handleInvitation(id, env, volunteer)) !== 204) failed = true
        await delay(1000)
      }
    } catch {
      console.error(
        "Invitation sweep failed",
        volunteer ? "Volunteers" : "Get Involved"
      )
      failed = true
    }
  }
  if (failed) throw new Error("Incomplete invitation sweep")
}
