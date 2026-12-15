import { handleSchedule } from "@vercel/schedules"
import { syncNotion } from "@lesslonely/notion"

export const maxDuration = 75

export const POST = handleSchedule(async () => {
  await syncNotion()
})
