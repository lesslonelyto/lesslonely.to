/** Links that keep a calendar app following one of the site's .ics addresses. */
export function followLinks(path: string, origin: string) {
  const https = new URL(path, origin).href
  const webcal = https.replace(/^https?:/, "webcal:")
  return {
    copy: https,
    app: webcal,
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
  }
}
