import { DateTime } from "luxon"

export const torontoTimezone = "America/Toronto"

export const torontoDateTime = (instant: Date) =>
  DateTime.fromJSDate(instant, { zone: torontoTimezone }).setLocale("en-CA")

export const torontoNow = () => torontoDateTime(new Date())

export const torontoStartOfDay = (instant = torontoNow()) =>
  instant.setZone(torontoTimezone).startOf("day")

/**
 * Formats an event's start time into human-relatable relative phrasing
 * ("Happening now", "Starts in 45 min", "Starts in 1 hr", "Tomorrow", "In 3 days")
 * using America/Toronto calendar days.
 */
export function formatRelativeEventTime(
  startsAt: Date,
  options?: { now?: Date; endsAt?: Date | null }
): string | null {
  const nowInstant = options?.now ?? new Date()
  const now = torontoDateTime(nowInstant)
  const start = torontoDateTime(startsAt)
  const end = options?.endsAt ? torontoDateTime(options.endsAt) : null

  if (end && now >= start && now <= end) {
    return "Happening now"
  }

  const diffMinutes = Math.round(start.diff(now, "minutes").minutes)

  if (diffMinutes < 0) {
    if (diffMinutes >= -120) return "Happening now"
    return null
  }

  if (diffMinutes < 5) {
    return "Starting now"
  }

  if (diffMinutes < 60) {
    return `Starts in ${diffMinutes} min`
  }

  const startDay = torontoStartOfDay(start)
  const today = torontoStartOfDay(now)
  const dayDiff = Math.round(startDay.diff(today, "days").days)

  if (dayDiff === 0) {
    const hours = Math.floor(diffMinutes / 60)
    const mins = diffMinutes % 60
    if (hours < 6) {
      if (mins >= 15 && mins <= 45) {
        return `Starts in ${hours} hr ${mins} min`
      }
      const roundedHours = mins > 45 ? hours + 1 : hours
      return `Starts in ${roundedHours} ${roundedHours === 1 ? "hr" : "hrs"}`
    }
    return "Later today"
  }

  if (dayDiff === 1) {
    if (diffMinutes <= 360) {
      const roundedHours = Math.max(1, Math.round(diffMinutes / 60))
      return `Starts in ${roundedHours} ${roundedHours === 1 ? "hr" : "hrs"}`
    }
    return "Tomorrow"
  }

  if (dayDiff <= 6) {
    return `In ${dayDiff} days`
  }

  if (dayDiff <= 13) {
    return "Next week"
  }

  return null
}
