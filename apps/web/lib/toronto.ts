import { DateTime } from "luxon"

export const torontoTimezone = "America/Toronto"

export const torontoDateTime = (instant: Date) =>
  DateTime.fromJSDate(instant, { zone: torontoTimezone }).setLocale("en-CA")

export const torontoNow = () => torontoDateTime(new Date())

export const torontoStartOfDay = (instant = torontoNow()) =>
  instant.setZone(torontoTimezone).startOf("day")
