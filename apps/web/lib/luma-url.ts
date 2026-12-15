export function withLumaSource(href: string): string {
  const url = URL.parse(href)
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
    return href
  if (url.hostname !== "luma.com" && url.hostname !== "lu.ma") return href

  url.searchParams.set("utm_source", "lesslonely.to")
  return url.href
}
