import { lookup } from "node:dns/promises"
import { mkdir, writeFile } from "node:fs/promises"
import { isIP } from "node:net"
import { join } from "node:path"
import { redactSecrets } from "./redaction.ts"
import type { ToolPack } from "./types.ts"

export type CdpBrowserToolPackOptions = {
  /** Loopback Chrome DevTools Protocol base URL (default `"http://127.0.0.1:9222"`). */
  readonly cdpBaseUrl: string
  /** Human-facing hint shown when a platform requires interactive login (e.g. SSH tunnel command). */
  readonly loginHandoffHint?: string
  /** Optional directory for saving PNG screenshots. */
  readonly screenshotsDir?: string
  /** Secrets redacted from all page text/URL outputs before returning to the model. */
  readonly knownSecrets?: readonly string[]
  readonly fetchImpl?: typeof fetch
  /** Optional DNS lookup override for testing. */
  readonly lookupImpl?: (
    hostname: string
  ) => Promise<readonly { address: string }[]>
}

type CdpTarget = {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly url: string
  readonly webSocketDebuggerUrl?: string
}

const BLOCKED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "::",
  "metadata.google.internal",
])

/** Returns true if an IPv4 or IPv6 address belongs to loopback, private, link-local, or unspecified ranges. */
export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  const ip =
    rawIp
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? ""
  const v = isIP(ip)
  if (v === 4) {
    const parts = ip.split(".").map(Number)
    const [a, b] = [parts[0] ?? 0, parts[1] ?? 0]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (v === 6) {
    if (ip === "::1" || ip === "::") return true
    // IPv4-mapped IPv6: ::ffff:127.0.0.1 or ::ffff:7f00:1
    if (ip.startsWith("::ffff:")) {
      const tail = ip.slice("::ffff:".length)
      if (isIP(tail) === 4) return isPrivateOrLoopbackIp(tail)
      const hexParts = tail.split(":")
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0]!, 16)
        const lo = Number.parseInt(hexParts[1]!, 16)
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
          return isPrivateOrLoopbackIp(ipv4)
        }
      }
      return true
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHextet = Number.parseInt(ip.split(":")[0] || "0", 16)
    if ((firstHextet & 0xfe00) === 0xfc00) return true // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true // fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true // ff00::/8
    return false
  }
  return false
}

/**
 * Synchronous URL syntax & host SSRF check (blocks non-http(s), localhost/internal domains,
 * and private/loopback IPv4 & IPv6 literals including IPv4-mapped IPv6).
 */
export function validateBrowserUrl(
  rawUrl: string
):
  | { readonly ok: true; readonly url: string; readonly hostname: string }
  | { readonly ok: false; readonly reason: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return { ok: false, reason: "Invalid URL format." }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `Protocol '${parsed.protocol}' is not allowed; use http:// or https://.`,
    }
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    return {
      ok: false,
      reason: `Host '${host}' is blocked for security (local/internal network).`,
    }
  }
  if (isIP(host) !== 0 && isPrivateOrLoopbackIp(host)) {
    return { ok: false, reason: `Private or loopback IP '${host}' is blocked.` }
  }
  return { ok: true, url: parsed.toString(), hostname: host }
}

/** Full async SSRF validation: static URL check + DNS resolution verifying every returned IP is public. */
export async function assertPublicBrowserUrl(
  rawUrl: string,
  lookupImpl?: (hostname: string) => Promise<readonly { address: string }[]>
): Promise<string> {
  const check = validateBrowserUrl(rawUrl)
  if (!check.ok) throw new Error(check.reason)
  if (isIP(check.hostname) !== 0) return check.url

  const resolveDns = lookupImpl ?? ((h: string) => lookup(h, { all: true }))
  let addrs: readonly { address: string }[]
  try {
    addrs = await resolveDns(check.hostname)
  } catch {
    throw new Error(`Could not resolve host '${check.hostname}'.`)
  }
  if (addrs.length === 0) {
    throw new Error(`Host '${check.hostname}' resolved to no IP addresses.`)
  }
  for (const entry of addrs) {
    if (isPrivateOrLoopbackIp(entry.address)) {
      throw new Error(
        `Host '${check.hostname}' resolved to non-public IP '${entry.address}' (blocked).`
      )
    }
  }
  return check.url
}

class CdpSession {
  private nextId = 1
  private readonly pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >()

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as {
          id?: number
          result?: unknown
          error?: { message?: string }
        }
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id)
          if (entry) {
            this.pending.delete(msg.id)
            if (msg.error)
              entry.reject(new Error(msg.error.message || "CDP error"))
            else entry.resolve(msg.result)
          }
        }
      } catch {
        // ignore non-JSON frames
      }
    })
    ws.addEventListener("close", () => {
      for (const entry of this.pending.values()) {
        entry.reject(new Error("CDP WebSocket closed"))
      }
      this.pending.clear()
    })
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        try {
          ws.close()
        } catch {
          // ignore
        }
        reject(new Error("Timed out connecting to Chrome CDP WebSocket."))
      }, timeoutMs)
      ws.addEventListener("open", () => {
        clearTimeout(timer)
        resolve(new CdpSession(ws))
      })
      ws.addEventListener("error", () => {
        clearTimeout(timer)
        reject(new Error("Failed to connect to Chrome CDP WebSocket."))
      })
    })
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000
  ): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new Error(`CDP call '${method}' timed out after ${timeoutMs}ms.`)
        )
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v as T)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

/**
 * Lightweight, zero-bloat Chrome DevTools Protocol client connecting to a persistent headless Chrome
 * running on loopback (`--user-data-dir=... --remote-debugging-port=9222`).
 * Serializes tab access and enforces DNS + post-redirect SSRF validation on every page read.
 */
export class CdpBrowserClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly lookupImpl?: (
    hostname: string
  ) => Promise<readonly { address: string }[]>
  private readonly knownSecrets: readonly string[]
  private pageChain: Promise<unknown> = Promise.resolve()

  constructor(options: {
    readonly cdpBaseUrl: string
    readonly knownSecrets?: readonly string[]
    readonly fetchImpl?: typeof fetch
    readonly lookupImpl?: (
      hostname: string
    ) => Promise<readonly { address: string }[]>
  }) {
    this.baseUrl = options.cdpBaseUrl.replace(/\/+$/, "")
    this.fetchImpl = options.fetchImpl ?? fetch
    this.lookupImpl = options.lookupImpl
    this.knownSecrets = options.knownSecrets ?? []
  }

  async status(): Promise<{
    readonly reachable: boolean
    readonly browser?: string
    readonly tabs: readonly { title: string; url: string }[]
  }> {
    try {
      const [verRes, listRes] = await Promise.all([
        this.fetchImpl(`${this.baseUrl}/json/version`, {
          signal: AbortSignal.timeout(4_000),
        }),
        this.fetchImpl(`${this.baseUrl}/json/list`, {
          signal: AbortSignal.timeout(4_000),
        }),
      ])
      if (!verRes.ok || !listRes.ok) return { reachable: false, tabs: [] }
      const ver = (await verRes.json()) as { Browser?: string }
      const list = (await listRes.json()) as CdpTarget[]
      const pages = list
        .filter((t) => t.type === "page")
        .map((t) => ({ title: t.title, url: t.url }))
      return { reachable: true, browser: ver.Browser, tabs: pages }
    } catch {
      return { reachable: false, tabs: [] }
    }
  }

  private async getOrCreatePageTarget(): Promise<CdpTarget> {
    const listRes = await this.fetchImpl(`${this.baseUrl}/json/list`, {
      signal: AbortSignal.timeout(5_000),
    })
    if (!listRes.ok)
      throw new Error(
        `Chrome CDP unreachable at ${this.baseUrl} (${listRes.status}).`
      )
    const list = (await listRes.json()) as CdpTarget[]
    const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
    if (page) return page
    const createRes = await this.fetchImpl(
      `${this.baseUrl}/json/new?about:blank`,
      {
        method: "PUT",
        signal: AbortSignal.timeout(5_000),
      }
    )
    if (!createRes.ok)
      throw new Error("Failed to open a new persistent Chrome tab.")
    return (await createRes.json()) as CdpTarget
  }

  private withPage<T>(fn: (cdp: CdpSession) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const target = await this.getOrCreatePageTarget()
      if (!target.webSocketDebuggerUrl)
        throw new Error("Chrome tab missing webSocketDebuggerUrl.")
      const cdp = await CdpSession.connect(target.webSocketDebuggerUrl)
      try {
        await cdp.send("Page.enable")
        await cdp.send("Runtime.enable")
        return await fn(cdp)
      } finally {
        cdp.close()
      }
    }
    const next = this.pageChain.catch(() => {}).then(run)
    this.pageChain = next.catch(() => {})
    return next
  }

  private async readPageInsideSession(
    cdp: CdpSession,
    maxChars = 4_000
  ): Promise<{
    readonly url: string
    readonly title: string
    readonly text: string
    readonly loginWallDetected: boolean
    readonly links: readonly { readonly text: string; readonly href: string }[]
  }> {
    const hrefRes = await cdp.send<{ result?: { value?: string } }>(
      "Runtime.evaluate",
      {
        expression: "location.href",
        returnByValue: true,
      }
    )
    const currentUrl = hrefRes.result?.value ?? ""
    if (currentUrl && currentUrl !== "about:blank") {
      try {
        await assertPublicBrowserUrl(currentUrl, this.lookupImpl)
      } catch (err) {
        // Redirect or clicked link landed on a non-public host -> immediately blank tab & block exfiltration
        await cdp.send("Page.navigate", { url: "about:blank" }).catch(() => {})
        throw new Error(
          `Blocked non-public page destination (${err instanceof Error ? err.message : String(err)}).`
        )
      }
    }

    const expr = `(() => {
      const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
      const hasPassword = Boolean(document.querySelector('input[type="password"]'));
      const lower = (document.title + " " + location.href + " " + text.slice(0, 800)).toLowerCase();
      const loginWall = hasPassword || /\\b(sign in|log in|login|verify you are human|captcha|two-factor|2fa)\\b/.test(lower);
      const links = Array.from(document.querySelectorAll("a[href]"))
        .map(a => ({ text: (a.textContent || "").trim().slice(0, 80), href: a.href }))
        .filter(l => l.text && /^https?:\\/\\//.test(l.href))
        .slice(0, 25);
      return { url: location.href, title: document.title || "", text: text.slice(0, ${Math.max(500, Math.min(12_000, maxChars))}), loginWall, links };
    })()`
    const evalRes = await cdp.send<{
      result?: {
        value?: {
          url: string
          title: string
          text: string
          loginWall: boolean
          links: Array<{ text: string; href: string }>
        }
      }
    }>("Runtime.evaluate", { expression: expr, returnByValue: true })
    const val = evalRes.result?.value ?? {
      url: "",
      title: "",
      text: "",
      loginWall: false,
      links: [],
    }
    return {
      url: redactSecrets(val.url, this.knownSecrets),
      title: redactSecrets(val.title, this.knownSecrets),
      text: redactSecrets(val.text, this.knownSecrets),
      loginWallDetected: val.loginWall,
      links: val.links.map((l) => ({
        text: redactSecrets(l.text, this.knownSecrets),
        href: redactSecrets(l.href, this.knownSecrets),
      })),
    }
  }

  async readPage(
    maxChars = 4_000
  ): Promise<ReturnType<CdpBrowserClient["readPageInsideSession"]>> {
    return this.withPage((cdp) => this.readPageInsideSession(cdp, maxChars))
  }

  async navigate(
    rawUrl: string,
    waitMs = 2_500
  ): Promise<ReturnType<CdpBrowserClient["readPageInsideSession"]>> {
    const safeUrl = await assertPublicBrowserUrl(rawUrl, this.lookupImpl)
    return this.withPage(async (cdp) => {
      await cdp.send("Page.navigate", { url: safeUrl })
      await new Promise((r) =>
        setTimeout(r, Math.max(500, Math.min(10_000, waitMs)))
      )
      return this.readPageInsideSession(cdp)
    })
  }

  async click(
    selectorOrText: string,
    waitMs = 1_500
  ): Promise<ReturnType<CdpBrowserClient["readPageInsideSession"]>> {
    return this.withPage(async (cdp) => {
      const arg = JSON.stringify(selectorOrText)
      const expr = `(() => {
        const q = ${arg};
        let el = null;
        try { el = document.querySelector(q); } catch {}
        if (!el) {
          const lower = q.toLowerCase();
          el = Array.from(document.querySelectorAll("a, button, [role='button'], input[type='submit']"))
            .find(n => (n.textContent || n.getAttribute("aria-label") || "").trim().toLowerCase().includes(lower));
        }
        if (!el) return { clicked: false };
        el.click();
        return { clicked: true };
      })()`
      const res = await cdp.send<{
        result?: { value?: { clicked?: boolean } }
      }>("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
      })
      if (!res.result?.value?.clicked) {
        throw new Error(
          `Could not find clickable element matching '${selectorOrText}'.`
        )
      }
      await new Promise((r) =>
        setTimeout(r, Math.max(300, Math.min(8_000, waitMs)))
      )
      return this.readPageInsideSession(cdp)
    })
  }

  async fill(
    selector: string,
    value: string,
    submit = false
  ): Promise<ReturnType<CdpBrowserClient["readPageInsideSession"]>> {
    return this.withPage(async (cdp) => {
      const sel = JSON.stringify(selector)
      const val = JSON.stringify(value)
      const expr = `(() => {
        const el = document.querySelector(${sel});
        if (!el) return { ok: false, reason: "Element not found" };
        if (el.type === "password") return { ok: false, reason: "Refusing to type into password fields via tool; hand off login to a human." };
        el.focus();
        el.value = ${val};
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        if (${submit ? "true" : "false"} && el.form) el.form.submit();
        return { ok: true };
      })()`
      const res = await cdp.send<{
        result?: { value?: { ok?: boolean; reason?: string } }
      }>("Runtime.evaluate", {
        expression: expr,
        returnByValue: true,
      })
      if (!res.result?.value?.ok) {
        throw new Error(
          res.result?.value?.reason || `Could not fill '${selector}'.`
        )
      }
      if (submit) await new Promise((r) => setTimeout(r, 1_800))
      return this.readPageInsideSession(cdp)
    })
  }

  async screenshot(
    outputPath: string
  ): Promise<{ readonly path: string; readonly bytes: number }> {
    return this.withPage(async (cdp) => {
      const res = await cdp.send<{ data?: string }>("Page.captureScreenshot", {
        format: "png",
      })
      if (!res.data) throw new Error("Chrome returned empty screenshot data.")
      const buf = Buffer.from(res.data, "base64")
      await writeFile(outputPath, buf)
      return { path: outputPath, bytes: buf.byteLength }
    })
  }
}

/**
 * Generic `#ops` ToolPack backed by a persistent Headless Chrome profile over loopback CDP.
 * Reuses the exact same browser profile across sessions so once a human logs in via SSH DevTools
 * (`chrome://inspect`), the bot stays logged in for future research tasks.
 */
export function createBrowserToolPack(
  options: CdpBrowserToolPackOptions
): ToolPack {
  const client = new CdpBrowserClient(options)
  const loginHint =
    options.loginHandoffHint ??
    "SSH-tunnel port 9222 to the host running the browser, open `chrome://inspect` on your computer, click inspect on the tab to log in inside the persistent profile, then reply here to continue."

  return {
    name: "browser",
    description:
      "Persistent headless Chrome browser tools over loopback CDP (reuses one login profile across sessions).",
    tools: [
      {
        name: "browser_status",
        description:
          "Check whether the persistent headless Chrome browser is running, list open tabs, and get login handoff instructions.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: { type: "object", properties: {} },
        execute: async () => {
          const st = await client.status()
          return { ...st, loginHandoffHint: loginHint }
        },
      },
      {
        name: "browser_navigate",
        description:
          "Navigate the persistent headless Chrome profile to a public http(s) URL for web research. Reuses existing logged-in cookies; flags if a login wall or CAPTCHA is detected so you can ask a human to log in.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: {
          type: "object",
          properties: {
            url: {
              type: "string",
              description: "Public https:// URL to visit.",
            },
            waitMs: {
              type: "number",
              description:
                "Optional render wait in ms (default 2500, max 10000).",
            },
          },
          required: ["url"],
        },
        execute: async (args: { url: string; waitMs?: number }) => {
          const page = await client.navigate(args.url, args.waitMs)
          return {
            ...page,
            ...(page.loginWallDetected ? { loginHandoffHint: loginHint } : {}),
          }
        },
      },
      {
        name: "browser_read_page",
        description:
          "Read the current URL, title, visible text, and top links from the persistent headless Chrome tab.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: {
          type: "object",
          properties: {
            maxChars: {
              type: "number",
              description:
                "Max text chars to return (default 4000, max 12000).",
            },
          },
        },
        execute: async (args: { maxChars?: number }) => {
          const page = await client.readPage(args.maxChars)
          return {
            ...page,
            ...(page.loginWallDetected ? { loginHandoffHint: loginHint } : {}),
          }
        },
      },
      {
        name: "browser_click",
        description:
          "Click a link or button on the current persistent Chrome page by CSS selector or visible button text.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: {
          type: "object",
          properties: {
            target: {
              type: "string",
              description: "CSS selector or visible text of the button/link.",
            },
          },
          required: ["target"],
        },
        execute: async (args: { target: string }) => {
          const page = await client.click(args.target)
          return {
            ...page,
            ...(page.loginWallDetected ? { loginHandoffHint: loginHint } : {}),
          }
        },
      },
      {
        name: "browser_fill",
        description:
          "Fill a non-password input field (e.g. search bar or filter) on the current persistent Chrome page. Refuses password fields so humans handle logins safely.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: {
          type: "object",
          properties: {
            selector: {
              type: "string",
              description: "CSS selector for the input.",
            },
            value: { type: "string", description: "Text to type." },
            submit: {
              type: "boolean",
              description: "Submit parent form after filling (default false).",
            },
          },
          required: ["selector", "value"],
        },
        execute: async (args: {
          selector: string
          value: string
          submit?: boolean
        }) => client.fill(args.selector, args.value, args.submit === true),
      },
      {
        name: "browser_screenshot",
        description:
          "Save a PNG screenshot of the current persistent headless Chrome page for debugging or inspection.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: {
          type: "object",
          properties: {
            label: {
              type: "string",
              description: "Optional short filename label.",
            },
          },
        },
        execute: async (args: { label?: string }) => {
          const dir =
            options.screenshotsDir ?? join(process.cwd(), "data", "screenshots")
          await mkdir(dir, { recursive: true, mode: 0o700 })
          const safe =
            (args.label ?? "page")
              .replace(/[^a-zA-Z0-9_-]/g, "-")
              .slice(0, 40) || "page"
          const filePath = join(dir, `${Date.now()}-${safe}.png`)
          return client.screenshot(filePath)
        },
      },
    ],
  }
}
