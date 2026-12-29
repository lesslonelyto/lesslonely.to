import { assertPublicBrowserUrl } from "@agent-engine/core"

export type LinkCheck = {
  /** `unknown` means the site refused or timed out, which says nothing about the person. */
  readonly state: "opens" | "broken" | "unknown"
  readonly title?: string
  readonly description?: string
}

const MAX_BYTES = 200_000
const MAX_REDIRECTS = 4

const clean = (text: string | undefined, max: number) =>
  text
    ?.replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:x27|39);/g, "'")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max) || undefined

async function readStart(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ""
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  while (bytes < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    text += decoder.decode(value, { stream: true })
  }
  await reader.cancel().catch(() => {})
  return text
}

/**
 * Opens a link someone sent us and reads its title. Strangers choose these links, so every hop must be a public
 * address, and nothing from the page is ever run.
 */
export async function checkLink(
  rawUrl: string,
  options: {
    readonly fetchImpl?: typeof fetch
    readonly lookupImpl?: (
      hostname: string
    ) => Promise<readonly { address: string }[]>
  } = {}
): Promise<LinkCheck> {
  const fetchImpl = options.fetchImpl ?? fetch
  let url = rawUrl
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      try {
        url = await assertPublicBrowserUrl(url, options.lookupImpl)
      } catch {
        return { state: "broken" }
      }
      const response = await fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(6_000),
        headers: {
          accept: "text/html",
          "user-agent": "Mozilla/5.0 (link check)",
        },
      })
      const location = response.headers.get("location")
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => {})
        url = new URL(location, url).href
        continue
      }
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel().catch(() => {})
        return { state: "broken" }
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        return { state: "unknown" }
      }
      const html = await readStart(response)
      const title = clean(
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
        120
      )
      // Instagram and others show bots a login page whether or not the link is right.
      if (title && /\b(?:log ?in|sign in|just a moment)\b/i.test(title))
        return { state: "unknown" }
      const meta = html.match(
        /<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']*)["']/i
      )
      return {
        state: "opens",
        title,
        description: clean(meta?.[1], 300),
      }
    }
    return { state: "unknown" }
  } catch {
    return { state: "unknown" }
  }
}
