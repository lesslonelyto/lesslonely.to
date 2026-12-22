export type WhatsAppRawEvent =
  | {
      readonly kind: "message"
      readonly providerEventId?: string
      readonly chatJid: string
      readonly messageId: string
      readonly senderJids: readonly string[]
      readonly senderName?: string
      readonly text: string
      readonly quotedMessageId?: string
      readonly quotedSenderJid?: string
      readonly quotedSenderName?: string
      readonly quotedText?: string
      readonly mentionedJids?: readonly string[]
      /** True when sent by the paired account itself (only delivered in own-number mode). */
      readonly fromSelf?: boolean
      readonly timestamp: number
    }
  | {
      readonly kind: "reaction"
      readonly providerEventId?: string
      readonly chatJid: string
      readonly messageId: string
      readonly targetMessageId: string
      readonly senderJids: readonly string[]
      readonly senderName?: string
      readonly emoji: string
      readonly fromSelf?: boolean
      readonly timestamp: number
    }
  | {
      readonly kind: "poll_vote"
      readonly providerEventId?: string
      readonly chatJid: string
      readonly messageId: string
      readonly targetMessageId: string
      readonly senderJids: readonly string[]
      readonly senderName?: string
      readonly selectedOptions: readonly string[]
      readonly fromSelf?: boolean
      readonly timestamp: number
    }

export type WhatsAppSendTextInput = {
  readonly chatJid: string
  readonly text: string
  readonly quoteMessageId?: string
  readonly mentions?: readonly string[]
}

export type WhatsAppSendReactionInput = {
  readonly chatJid: string
  readonly targetMessageId: string
  readonly emoji: string
}

export type WhatsAppSendPollInput = {
  readonly chatJid: string
  readonly question: string
  readonly options: readonly string[]
  readonly selectableCount?: number
}

export interface WhatsAppDriver {
  readonly kind: string
  getSelfJids(): readonly string[]
  isReady?(): boolean
  start(
    onEvent: (event: WhatsAppRawEvent) => Promise<void>,
    onHealthError?: (code: number | undefined, reason: string) => void
  ): Promise<void>
  stop(): Promise<void>
  sendText(
    input: WhatsAppSendTextInput
  ): Promise<{ messageId: string; serializedId?: string }>
  editText?(input: {
    readonly chatJid: string
    readonly messageId: string
    readonly text: string
  }): Promise<void>
  sendReaction(input: WhatsAppSendReactionInput): Promise<void>
  sendPoll?(input: WhatsAppSendPollInput): Promise<{ messageId: string }>
  sendLocation?(input: {
    readonly chatJid: string
    readonly latitude: number
    readonly longitude: number
    readonly title?: string
  }): Promise<{ messageId: string }>
  sendCalendarEvent?(input: {
    readonly chatJid: string
    readonly name: string
    readonly description?: string
    readonly startTimeSec: number
    readonly endTimeSec?: number
    readonly locationName?: string
  }): Promise<{ messageId: string }>
  pinMessage?(input: {
    readonly chatJid: string
    readonly messageId: string
    readonly durationSeconds?: number
  }): Promise<void>
  unpinMessage?(input: {
    readonly chatJid: string
    readonly messageId: string
  }): Promise<void>
  sendPresence?(chatJid: string, state: "composing" | "paused"): Promise<void>
  listGroupParticipantNames?(chatJid: string): Promise<readonly string[]>
}

export function isGroupJid(jid: string): boolean {
  return jid.endsWith("@g.us")
}

/**
 * Normalizes a WhatsApp JID for identity matching (strips `:device` suffix and converts `@c.us` -> `@s.whatsapp.net`).
 * Does NOT coerce arbitrary text without `@` unless it looks like a pure phone number (`+1416...` or 7-15 digits).
 */
export function normalizeWhatsAppJid(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  const atIdx = trimmed.indexOf("@")
  if (atIdx === -1) {
    if (/^\+?\d{7,15}$/.test(trimmed)) {
      return `${trimmed.replace(/^\+/, "")}@s.whatsapp.net`
    }
    return trimmed
  }
  const userPart = trimmed.slice(0, atIdx).split(":")[0]!
  const domain = trimmed.slice(atIdx + 1)
  if (domain === "c.us") return `${userPart}@s.whatsapp.net`
  return `${userPart}@${domain}`
}

export function toEngineAliases(jids: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of jids) {
    if (!raw) continue
    const norm = normalizeWhatsAppJid(raw)
    if (norm.endsWith("@lid")) {
      out.add(`wa:lid:${norm}`)
    } else if (norm.endsWith("@s.whatsapp.net")) {
      out.add(`wa:pn:${norm}`)
      const digits = norm.split("@")[0]!
      if (digits) out.add(`phone:+${digits}`)
    } else if (norm.includes("@")) {
      out.add(`wa:${norm}`)
    }
  }
  return [...out]
}

/**
 * Extracts the bare WhatsApp stanza ID from any WAHA / Baileys ID representation:
 * - `"true_1203630001@g.us_3EB0ABC123"` -> `"3EB0ABC123"`
 * - `"false_1203630001@g.us_3EB0ABC123_998877@lid"` -> `"3EB0ABC123"`
 * - `{ id: "3EB0ABC123", _serialized: "true_..." }` -> `"3EB0ABC123"`
 * - `"3EB0ABC123"` -> `"3EB0ABC123"`
 */
export function extractStanzaId(raw: unknown): string | null {
  if (!raw) return null
  if (typeof raw === "object") {
    const obj = raw as {
      id?: unknown
      _serialized?: unknown
      key?: { id?: unknown }
    }
    if (typeof obj.id === "string" && obj.id.trim())
      return extractStanzaId(obj.id)
    if (typeof obj.key?.id === "string" && obj.key.id.trim())
      return extractStanzaId(obj.key.id)
    if (typeof obj._serialized === "string" && obj._serialized.trim())
      return extractStanzaId(obj._serialized)
    return null
  }
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  // WAHA serialized format: (true|false)_<chatJid>_<stanzaId>[_<participantJid>]
  const serializedMatch = /^(?:true|false)_[^_]+@[^_]+_([^_]+)(?:_.*)?$/.exec(
    trimmed
  )
  if (serializedMatch) {
    return serializedMatch[1]!
  }
  return trimmed
}
