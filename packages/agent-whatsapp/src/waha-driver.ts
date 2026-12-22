import { createHmac, timingSafeEqual } from "node:crypto"
import {
  extractStanzaId,
  normalizeWhatsAppJid,
  type WhatsAppDriver,
  type WhatsAppRawEvent,
  type WhatsAppSendPollInput,
  type WhatsAppSendReactionInput,
  type WhatsAppSendTextInput,
} from "./types.ts"

export type WahaDriverOptions = {
  /** Base URL of your self-hosted WAHA container (recommended: `GOWS` / whatsmeow engine). */
  readonly baseUrl: string
  readonly apiKey?: string
  readonly session?: string
  readonly selfJids?: readonly string[]
  readonly fetchImpl?: typeof fetch
  /**
   * Own-number mode: the paired WhatsApp account is also a human user (e.g. the operator's personal number).
   * Forwards `fromMe` messages/reactions (flagged `fromSelf`) so the surface can decide which ones are human input.
   * Requires WAHA to deliver `message.any` events.
   */
  readonly acceptOwnMessages?: boolean
}

/**
 * Verifies WAHA's `X-Webhook-Hmac` (hex-encoded HMAC-SHA512 over raw request bytes).
 */
export function verifyWahaWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | null,
  hmacKey: string
): boolean {
  if (!signatureHeader || !hmacKey) return false
  const provided = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8")
  const expected = Buffer.from(
    createHmac("sha512", hmacKey).update(rawBody).digest("hex"),
    "utf8"
  )
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  )
}

function asObj(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {}
}

function extractGowsAndNowebMeta(payload: Record<string, unknown>) {
  const data = asObj(payload._data)
  const info = asObj(data.Info) // WAHA GOWS (whatsmeow)
  const key = asObj(data.key) // WAHA NOWEB (Baileys)
  const msg = asObj(data.Message) // WAHA GOWS protobuf message
  const extMsg = asObj(msg.extendedTextMessage)
  const ctxInfo = asObj(extMsg.contextInfo)

  const senderCandidates = [
    typeof payload.participant === "string" ? payload.participant : "",
    typeof info.Sender === "string" ? info.Sender : "",
    typeof info.SenderAlt === "string" ? info.SenderAlt : "",
    typeof key.participant === "string" ? key.participant : "",
    typeof key.participantAlt === "string" ? key.participantAlt : "",
    typeof data.participantAlt === "string" ? data.participantAlt : "",
  ].filter(Boolean)

  const senderName =
    (typeof info.PushName === "string" && info.PushName.trim()) ||
    (typeof data.pushName === "string" && data.pushName.trim()) ||
    (typeof data.notifyName === "string" && data.notifyName.trim()) ||
    undefined

  const mentionedJids: string[] = []
  if (Array.isArray(payload.mentionedIds)) {
    mentionedJids.push(...payload.mentionedIds.map(String))
  }
  if (Array.isArray(ctxInfo.mentionedJid)) {
    mentionedJids.push(...ctxInfo.mentionedJid.map(String))
  }
  if (Array.isArray(ctxInfo.mentionedJID)) {
    mentionedJids.push(...ctxInfo.mentionedJID.map(String))
  }

  const replyTo = asObj(payload.replyTo)
  const replyToData = asObj(replyTo._data)
  const replyToInfo = asObj(replyToData.Info)
  const quotedMsg = asObj(ctxInfo.quotedMessage)
  const quotedExt = asObj(quotedMsg.extendedTextMessage)
  const quotedImg = asObj(quotedMsg.imageMessage)
  const quotedVid = asObj(quotedMsg.videoMessage)
  const quotedPoll = asObj(
    quotedMsg.pollCreationMessage ?? quotedMsg.pollCreationMessageV3
  )

  const quotedMessageId =
    extractStanzaId(replyTo.id) ??
    extractStanzaId(ctxInfo.stanzaID) ??
    extractStanzaId(ctxInfo.stanzaId) ??
    undefined

  const quotedSenderJid =
    (typeof replyTo.participant === "string" && replyTo.participant.trim()) ||
    (typeof ctxInfo.participant === "string" && ctxInfo.participant.trim()) ||
    undefined

  const quotedSenderName =
    (typeof replyToInfo.PushName === "string" && replyToInfo.PushName.trim()) ||
    (typeof replyToData.PushName === "string" && replyToData.PushName.trim()) ||
    (typeof replyToData.pushName === "string" && replyToData.pushName.trim()) ||
    undefined

  const rawQuotedText =
    (typeof replyTo.body === "string" && replyTo.body.trim()) ||
    (typeof quotedMsg.conversation === "string" &&
      quotedMsg.conversation.trim()) ||
    (typeof quotedExt.text === "string" && quotedExt.text.trim()) ||
    (typeof quotedImg.caption === "string" && quotedImg.caption.trim()) ||
    (typeof quotedVid.caption === "string" && quotedVid.caption.trim()) ||
    (typeof quotedPoll.name === "string" &&
      `[Poll] ${quotedPoll.name.trim()}`) ||
    undefined

  return {
    senderCandidates,
    senderName,
    mentionedJids,
    quotedMessageId,
    quotedSenderJid,
    quotedSenderName,
    quotedText: rawQuotedText,
  }
}

/**
 * Live WAHA (`GOWS`/whatsmeow recommended) driver:
 * - Normalizes message, reply, and reaction IDs to bare WhatsApp stanza IDs (never invents synthetic IDs).
 * - Extracts WAHA GOWS (`_data.Info.SenderAlt`, `PushName`, `mentionedJid`) and NOWEB (`_data.key.participantAlt`) fields.
 * - Falls back to `GET /api/{session}/lids/{lid}` and caches LID -> phone JID mappings.
 * - Verifies incoming webhook `session` matches configured session and refreshes `me` on `WORKING`.
 */
export class WahaDriver implements WhatsAppDriver {
  readonly kind = "waha"

  private readonly baseUrl: string
  private readonly apiKey?: string
  private readonly session: string
  private readonly selfJids: Set<string>
  private readonly fetchImpl: typeof fetch
  private readonly acceptOwnMessages: boolean
  private readonly lidToPnCache = new Map<string, string | null>()
  private sessionWorking = false
  private onEvent?: (event: WhatsAppRawEvent) => Promise<void>
  private onHealthError?: (code: number | undefined, reason: string) => void

  constructor(options: WahaDriverOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "")
    this.apiKey = options.apiKey
    this.session = options.session ?? "default"
    this.selfJids = new Set((options.selfJids ?? []).map(normalizeWhatsAppJid))
    this.fetchImpl = options.fetchImpl ?? fetch
    this.acceptOwnMessages = options.acceptOwnMessages ?? false
  }

  /** For own messages WAHA may put our JID in `from` and the chat in `to`; prefer whichever is a group JID. */
  private resolveChatJid(
    payload: Record<string, unknown>,
    fromMe: boolean
  ): string {
    const candidates = [payload.from, payload.to, payload.chatId].filter(
      (v): v is string => typeof v === "string" && v.length > 0
    )
    const group = candidates.find((c) => c.endsWith("@g.us"))
    if (group) return group
    if (fromMe)
      return String(payload.to ?? payload.chatId ?? payload.from ?? "")
    return String(payload.from ?? payload.chatId ?? "")
  }

  getSelfJids(): readonly string[] {
    return [...this.selfJids]
  }

  isReady(): boolean {
    return this.sessionWorking || this.selfJids.size > 0
  }

  async refreshSelfInfo(): Promise<void> {
    try {
      const info = await this.request<{
        status?: string
        me?: { id?: string; lid?: string }
      }>(`/api/sessions/${encodeURIComponent(this.session)}`, "GET")
      if (info.me?.id) this.selfJids.add(normalizeWhatsAppJid(info.me.id))
      if (info.me?.lid) this.selfJids.add(normalizeWhatsAppJid(info.me.lid))
      if (info.status === "WORKING") this.sessionWorking = true
    } catch {
      // Allow starting even if WAHA session isn't paired yet
    }
  }

  async start(
    onEvent: (event: WhatsAppRawEvent) => Promise<void>,
    onHealthError?: (code: number | undefined, reason: string) => void
  ): Promise<void> {
    this.onEvent = onEvent
    this.onHealthError = onHealthError
    await this.refreshSelfInfo()
  }

  async stop(): Promise<void> {
    this.onEvent = undefined
  }

  private async resolveLidToPn(lid: string): Promise<string | null> {
    const norm = normalizeWhatsAppJid(lid)
    if (!norm.endsWith("@lid")) return null
    if (this.lidToPnCache.has(norm)) return this.lidToPnCache.get(norm) ?? null
    try {
      const res = await this.request<{ pn?: string; phoneNumber?: string }>(
        `/api/${encodeURIComponent(this.session)}/lids/${encodeURIComponent(norm)}`,
        "GET"
      )
      const pn = res.pn ?? res.phoneNumber ?? null
      const normalizedPn = pn ? normalizeWhatsAppJid(pn) : null
      if (normalizedPn) {
        this.lidToPnCache.set(norm, normalizedPn)
      }
      return normalizedPn
    } catch {
      // Never cache transient network/WAHA errors as permanent null (would break RBAC until restart)
      return null
    }
  }

  private async enrichSenderJids(
    rawSenders: readonly string[]
  ): Promise<string[]> {
    const out = new Set(rawSenders.filter(Boolean))
    const hasPn = [...out].some((j) =>
      normalizeWhatsAppJid(j).endsWith("@s.whatsapp.net")
    )
    if (!hasPn) {
      for (const jid of [...out]) {
        if (normalizeWhatsAppJid(jid).endsWith("@lid")) {
          const pn = await this.resolveLidToPn(jid)
          if (pn) out.add(pn)
        }
      }
    }
    return [...out]
  }

  /**
   * Processes an authenticated WAHA webhook body (`POST /webhooks/waha`).
   * Callers MUST verify `X-Webhook-Hmac` before calling this method.
   */
  async handleWebhook(body: Record<string, unknown>): Promise<void> {
    if (!this.onEvent) return

    // Bind webhook to our configured WAHA session
    if (typeof body.session === "string" && body.session !== this.session) {
      return
    }

    const eventType = String(body.event ?? "")
    const providerEventId = typeof body.id === "string" ? body.id : undefined
    const payload = asObj(body.payload)

    if (eventType === "session.status") {
      const status = String(payload.status ?? "")
      if (status === "WORKING") {
        this.sessionWorking = true
        await this.refreshSelfInfo()
      } else if (status === "FAILED" || status === "STOPPED") {
        this.sessionWorking = false
        this.onHealthError?.(undefined, `waha_session_${status.toLowerCase()}`)
      }
      return
    }

    if (eventType === "message" || eventType === "message.any") {
      const fromMe = payload.fromMe === true
      // Dedupe: others' messages come via `message`; own messages only via `message.any` (own-number mode).
      if (fromMe && (!this.acceptOwnMessages || eventType !== "message.any"))
        return
      if (!fromMe && eventType === "message.any") return
      const chatJid = this.resolveChatJid(payload, fromMe)
      const messageId = extractStanzaId(payload.id)
      if (!chatJid || !messageId) return

      const meta = extractGowsAndNowebMeta(payload)
      const rawSenders = [
        ...meta.senderCandidates,
        ...(fromMe ? this.selfJids : []),
        !fromMe && !chatJid.endsWith("@g.us") ? chatJid : "",
      ].filter(Boolean)
      const senderJids = await this.enrichSenderJids(rawSenders)

      await this.onEvent({
        kind: "message",
        providerEventId,
        chatJid,
        messageId,
        senderJids,
        senderName: meta.senderName,
        text: String(payload.body ?? ""),
        quotedMessageId: meta.quotedMessageId,
        quotedSenderJid: meta.quotedSenderJid,
        quotedSenderName: meta.quotedSenderName,
        quotedText: meta.quotedText,
        mentionedJids:
          meta.mentionedJids.length > 0 ? meta.mentionedJids : undefined,
        fromSelf: fromMe,
        timestamp:
          typeof payload.timestamp === "number"
            ? payload.timestamp * 1000
            : Date.now(),
      })
      return
    }

    if (eventType === "message.reaction") {
      const fromMe = payload.fromMe === true
      if (fromMe && !this.acceptOwnMessages) return
      const reaction = asObj(payload.reaction)
      const emoji = String(reaction.text ?? "")
      const targetMessageId = extractStanzaId(reaction.messageId)
      const chatJid = this.resolveChatJid(payload, fromMe)
      if (!emoji || !targetMessageId || !chatJid) return

      const meta = extractGowsAndNowebMeta(payload)
      const rawSenders = [
        ...meta.senderCandidates,
        ...(fromMe ? this.selfJids : []),
        !fromMe && !chatJid.endsWith("@g.us") ? chatJid : "",
      ].filter(Boolean)
      const senderJids = await this.enrichSenderJids(rawSenders)

      const messageId =
        extractStanzaId(payload.id) ?? `${targetMessageId}:react:${emoji}`
      await this.onEvent({
        kind: "reaction",
        providerEventId,
        chatJid,
        messageId,
        targetMessageId,
        senderJids,
        senderName: meta.senderName,
        emoji,
        fromSelf: fromMe,
        timestamp:
          typeof payload.timestamp === "number"
            ? payload.timestamp * 1000
            : Date.now(),
      })
      return
    }

    if (eventType === "poll.vote") {
      const vote = asObj(payload.vote)
      const poll = asObj(payload.poll)
      const fromMe = vote.fromMe === true || payload.fromMe === true
      if (fromMe && !this.acceptOwnMessages) return

      const chatCandidates = [
        poll.to,
        poll.from,
        vote.to,
        payload.from,
        payload.to,
        payload.chatId,
      ].filter((v): v is string => typeof v === "string" && v.length > 0)
      const chatJid =
        chatCandidates.find((c) => c.endsWith("@g.us")) ??
        chatCandidates[0] ??
        ""
      const targetMessageId =
        extractStanzaId(poll.id) ?? extractStanzaId(poll._serialized)
      const rawOptions = Array.isArray(vote.selectedOptions)
        ? vote.selectedOptions
        : []
      const selectedOptions = rawOptions
        .map((opt) =>
          typeof opt === "string"
            ? opt
            : typeof (opt as { name?: unknown })?.name === "string"
              ? String((opt as { name?: unknown }).name)
              : ""
        )
        .map((s) => s.trim())
        .filter(Boolean)
      // Note: selectedOptions may be empty when a user un-checks their vote in WhatsApp — forward it so ballots clear cleanly.
      if (!chatJid || !targetMessageId) return

      const meta = extractGowsAndNowebMeta(payload)
      const voterCandidates = [
        typeof vote.participant === "string" ? vote.participant : "",
        typeof vote.from === "string" ? vote.from : "",
        ...meta.senderCandidates,
        ...(fromMe ? this.selfJids : []),
      ].filter(Boolean)
      const senderJids = await this.enrichSenderJids(voterCandidates)
      await this.onEvent({
        kind: "poll_vote",
        providerEventId,
        chatJid,
        messageId: extractStanzaId(vote.id) ?? `${targetMessageId}:vote`,
        targetMessageId,
        senderJids,
        selectedOptions,
        fromSelf: fromMe,
        timestamp:
          typeof vote.timestamp === "number"
            ? vote.timestamp * 1000
            : Date.now(),
      })
    }
  }

  async sendText(
    input: WhatsAppSendTextInput
  ): Promise<{ messageId: string; serializedId?: string }> {
    const res = await this.request<Record<string, unknown>>(
      "/api/sendText",
      "POST",
      {
        session: this.session,
        chatId: input.chatJid,
        text: input.text,
        ...(input.quoteMessageId ? { reply_to: input.quoteMessageId } : {}),
        ...(input.mentions?.length ? { mentions: input.mentions } : {}),
      }
    )
    const stanzaId =
      extractStanzaId(res.id) ??
      extractStanzaId(res.key) ??
      extractStanzaId(res)
    if (!stanzaId) {
      throw new Error(
        "WAHA /api/sendText returned no message ID; refusing to synthesize one."
      )
    }
    const serializedId = typeof res.id === "string" ? res.id : undefined
    return { messageId: stanzaId, serializedId }
  }

  async editText(input: {
    readonly chatJid: string
    readonly messageId: string
    readonly text: string
  }): Promise<void> {
    await this.request(
      `/api/${encodeURIComponent(this.session)}/chats/${encodeURIComponent(input.chatJid)}/messages/${encodeURIComponent(input.messageId)}`,
      "PUT",
      { text: input.text }
    )
  }

  async sendReaction(input: WhatsAppSendReactionInput): Promise<void> {
    await this.request("/api/reaction", "PUT", {
      session: this.session,
      messageId: input.targetMessageId,
      reaction: input.emoji,
    })
  }

  async sendPoll(input: WhatsAppSendPollInput): Promise<{ messageId: string }> {
    const res = await this.request<Record<string, unknown>>(
      "/api/sendPoll",
      "POST",
      {
        session: this.session,
        chatId: input.chatJid,
        poll: {
          name: input.question,
          options: input.options,
          multipleAnswers: (input.selectableCount ?? 1) > 1,
        },
      }
    )
    const stanzaId = extractStanzaId(res.id) ?? extractStanzaId(res.key)
    if (!stanzaId) throw new Error("WAHA /api/sendPoll returned no message ID.")
    return { messageId: stanzaId }
  }

  async sendLocation(input: {
    readonly chatJid: string
    readonly latitude: number
    readonly longitude: number
    readonly title?: string
  }): Promise<{ messageId: string }> {
    const res = await this.request<Record<string, unknown>>(
      "/api/sendLocation",
      "POST",
      {
        session: this.session,
        chatId: input.chatJid,
        latitude: input.latitude,
        longitude: input.longitude,
        ...(input.title ? { title: input.title } : {}),
      }
    )
    const stanzaId =
      extractStanzaId(res.id) ?? extractStanzaId(res.key) ?? `loc_${Date.now()}`
    return { messageId: stanzaId }
  }

  async sendCalendarEvent(input: {
    readonly chatJid: string
    readonly name: string
    readonly description?: string
    readonly startTimeSec: number
    readonly endTimeSec?: number
    readonly locationName?: string
  }): Promise<{ messageId: string }> {
    const res = await this.request<Record<string, unknown>>(
      `/api/${encodeURIComponent(this.session)}/events`,
      "POST",
      {
        chatId: input.chatJid,
        event: {
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          startTime: input.startTimeSec,
          ...(input.endTimeSec ? { endTime: input.endTimeSec } : {}),
          ...(input.locationName
            ? { location: { name: input.locationName } }
            : {}),
        },
      }
    )
    const stanzaId =
      extractStanzaId(res.id) ?? extractStanzaId(res.key) ?? `evt_${Date.now()}`
    return { messageId: stanzaId }
  }

  async pinMessage(input: {
    readonly chatJid: string
    readonly messageId: string
    readonly durationSeconds?: number
  }): Promise<void> {
    await this.request(
      `/api/${encodeURIComponent(this.session)}/chats/${encodeURIComponent(input.chatJid)}/messages/${encodeURIComponent(input.messageId)}/pin`,
      "POST",
      { duration: input.durationSeconds ?? 7 * 24 * 3600 }
    )
  }

  async unpinMessage(input: {
    readonly chatJid: string
    readonly messageId: string
  }): Promise<void> {
    await this.request(
      `/api/${encodeURIComponent(this.session)}/chats/${encodeURIComponent(input.chatJid)}/messages/${encodeURIComponent(input.messageId)}/unpin`,
      "POST"
    )
  }

  async sendPresence(
    chatJid: string,
    state: "composing" | "paused"
  ): Promise<void> {
    const path = state === "composing" ? "/api/startTyping" : "/api/stopTyping"
    await this.request(path, "POST", { session: this.session, chatId: chatJid })
  }

  async listGroupParticipantNames(chatJid: string): Promise<readonly string[]> {
    try {
      const participants = await this.request<
        Array<{ pushName?: string; name?: string }>
      >(
        `/api/${encodeURIComponent(this.session)}/groups/${encodeURIComponent(chatJid)}/participants/v2`,
        "GET"
      )
      return participants
        .map((p) => (p.pushName ?? p.name ?? "").trim().split(/\s+/)[0] ?? "")
        .filter(Boolean)
    } catch {
      return []
    }
  }

  private async request<T = unknown>(
    path: string,
    method: "GET" | "POST" | "PUT",
    body?: unknown
  ): Promise<T> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    }
    if (this.apiKey) headers["x-api-key"] = this.apiKey
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => "")
      const err = new Error(
        `WAHA ${method} ${path} failed (${response.status}): ${text.slice(0, 200)}`
      ) as Error & {
        statusCode?: number
      }
      err.statusCode = response.status
      throw err
    }
    const contentType = response.headers.get("content-type") ?? ""
    if (!contentType.includes("application/json")) return {} as T
    return (await response.json()) as T
  }
}
