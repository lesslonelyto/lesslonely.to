import { handleSchedule } from "@vercel/schedules"
import { syncNotion } from "@/lib/notion-sync"

export const maxDuration = 75

export const POST = handleSchedule(async () => {
  await syncNotion()
})
