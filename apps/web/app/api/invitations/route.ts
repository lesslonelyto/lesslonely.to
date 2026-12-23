import { handleSchedule } from "@vercel/schedules"
import { sweepInvitations } from "@/lib/invitation-sweep"
export const maxDuration = 120
export const POST = handleSchedule(async () => {
  await sweepInvitations(process.env)
})
