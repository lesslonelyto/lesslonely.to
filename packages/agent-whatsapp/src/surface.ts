import type { SqliteDatabase } from "@agent-engine/core"
import {
  containsCredential,
  redactSecrets,
  type InboundEvent,
  type OutboundCalendarEvent,
  type OutboundLocation,
  type OutboundMentionTarget,
  type OutboundMessage,
  type OutboundMessageEdit,
  type OutboundPoll,
  type OutboundReaction,
  type QuotedMessageRef,
  type SurfaceAdapter,
} from "@agent-engine/core"
import { SafeOutboundQueue, type OutboundGuardOptions } from "./queue.ts"
import {
  extractStanzaId,
  isGroupJid,
  normalizeWhatsAppJid,
  toEngineAliases,
  type WhatsAppDriver,
  type WhatsAppRawEvent,
} from "./types.ts"

export type WhatsAppSurfaceOptions = {
  readonly driver: WhatsAppDriver
  readonly botTriggerNames?: readonly string[]
  readonly outboundGuard?: OutboundGuardOptions
  readonly recentHistorySize?: number
  /** Drop inbound messages older than this (ms) to avoid backlog bursts after downtime (default 5 min). */
  readonly maxEventAgeMs?: number
  /** Secrets redacted at the outbound send choke point. */
  readonly knownSecrets?: readonly string[]
  readonly now?: () => number
  /**
   * Own-number mode: the bot shares the operator's personal WhatsApp account.
   * - The operator's own messages are treated as human input (the driver must forward `fromSelf` events).
   * - Bot replies are prefixed with `replyPrefix` and that prefix + sent-ID tracking prevent reply loops.
   * - Native @mentions / quoting the account do NOT count as addressing the bot (they address the human);
   *   instead a message must START with a trigger name, e.g. "Courage, log a request...".
   */
  readonly ownNumberMode?: { readonly replyPrefix: string }
}

type BufferedMsg = {
  readonly messageId?: string
  readonly senderName: string
  readonly text: string
  readonly isBot: boolean
  readonly timestamp: number
}

type IndexedMsg = {
  readonly messageId: string
  readonly senderName: string
  readonly text: string
  readonly isBot: boolean
  readonly timestamp: number
  readonly parentMessageId?: string
}

const MAX_TRACKED_MSG_IDS = 2_000
const SENT_ID_RETENTION_MS = 90 * 24 * 60 * 60_000
const MAX_QUOTED_THREAD_DEPTH = 4

/**
 * Implements `@agent-engine/core`'s `SurfaceAdapter` over any `WhatsAppDriver`:
 * - Normalizes message IDs to bare stanza IDs for reliable reaction/proposal correlation
 * - Chains quoted replies back to their thread root so multi-hop replies keep conversation history
 * - Never buffers messages containing raw credentials into `recentByChat`
 * - Redacts secrets centrally at the outbound send choke point
 */
export class WhatsAppSurface implements SurfaceAdapter {
  readonly kind = "whatsapp"
  readonly queue: SafeOutboundQueue

  private readonly driver: WhatsAppDriver
  private database?: SqliteDatabase
  private readonly triggerPatterns: readonly RegExp[]
  private readonly recentHistorySize: number
  private readonly maxEventAgeMs: number
  private readonly knownSecrets: readonly string[]
  private readonly now: () => number
  private readonly recentByChat = new Map<string, BufferedMsg[]>()
  private readonly sentMessageIds = new Set<string>()
  /** Maps `chatJid:stanzaId` -> root `conversationKey` so quoted reply chains stay in one conversation. */
  private readonly messageToConvKey = new Map<string, string>()
  /** Maps `chatJid:stanzaId` -> WAHA serialized ID when needed for reply_to / react. */
  private readonly serializedIds = new Map<string, string>()
  private readonly ownNumberMode?: { readonly replyPrefix: string }
  private readonly leadingTriggerPatterns: readonly RegExp[]
  /** Reactions the bot itself sent (`chat:target:emoji` -> ts) so their echoes are never read as human approvals. */
  private readonly sentReactions = new Map<string, number>()
  /** Observed group members (`chatJid` -> `lowerName` -> `{ displayName, aliases }`) for native `@Name` tagging. */
  private readonly observedMembers = new Map<
    string,
    Map<string, { displayName: string; aliases: string[] }>
  >()
  /** Bounded credential-safe index of recent messages (`chatJid:stanzaId` -> IndexedMsg) for quote-thread reconstruction. */
  private readonly messageIndex = new Map<string, IndexedMsg>()

  constructor(options: WhatsAppSurfaceOptions) {
    this.driver = options.driver
    this.queue = new SafeOutboundQueue(options.outboundGuard)
    this.recentHistorySize = options.recentHistorySize ?? 12
    this.maxEventAgeMs = options.maxEventAgeMs ?? 5 * 60_000
    this.knownSecrets = options.knownSecrets ?? []
    this.now = options.now ?? Date.now
    this.triggerPatterns = (options.botTriggerNames ?? ["bot"]).map(
      (name) =>
        new RegExp(
          `(?:^|\\s)@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
          "i"
        )
    )
    this.ownNumberMode = options.ownNumberMode
    this.leadingTriggerPatterns = (options.botTriggerNames ?? ["bot"]).map(
      (name) =>
        new RegExp(
          `^\\s*[/@]?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
          "i"
        )
    )
  }

  /**
   * Remembers sent messages across restarts. WAHA needs a message's full ID to react to, quote or edit it, and the
   * engine only stores the bare one.
   */
  async initPersistence(database: SqliteDatabase): Promise<void> {
    await database.exec(`
      CREATE TABLE IF NOT EXISTS whatsapp_sent_ids (
        chat_jid TEXT NOT NULL,
        stanza_id TEXT NOT NULL,
        serialized_id TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY (chat_jid, stanza_id)
      ) STRICT;
    `)
    await database.run(
      "DELETE FROM whatsapp_sent_ids WHERE sent_at < ?",
      this.now() - SENT_ID_RETENTION_MS
    )
    const rows = await database.all<{
      chat_jid: string
      stanza_id: string
      serialized_id: string
    }>(
      "SELECT chat_jid, stanza_id, serialized_id FROM whatsapp_sent_ids ORDER BY sent_at DESC LIMIT ?",
      MAX_TRACKED_MSG_IDS
    )
    for (const row of rows.reverse()) {
      this.sentMessageIds.add(row.stanza_id)
      this.serializedIds.set(
        `${row.chat_jid}:${row.stanza_id}`,
        row.serialized_id
      )
    }
    this.database = database
  }

  private withReplyPrefix(text: string): string {
    if (!this.ownNumberMode) return text
    const prefix = this.ownNumberMode.replyPrefix.trim()
    if (text.trimStart().startsWith(prefix)) return text
    // Header-style prefixes (e.g. "*Courage*") always sit cleanly on their own top line;
    // inline prefixes ending in ":" (e.g. "🤖 Courage:") use a space on single-line replies.
    const separator = !prefix.endsWith(":") || text.includes("\n") ? "\n" : " "
    return `${prefix}${separator}${text}`
  }

  private isBotEcho(raw: WhatsAppRawEvent): boolean {
    if (raw.kind === "message") {
      const stanzaId = extractStanzaId(raw.messageId) ?? raw.messageId
      if (this.sentMessageIds.has(stanzaId)) return true
      const prefix = this.ownNumberMode?.replyPrefix.trim()
      return Boolean(prefix && raw.text.trimStart().startsWith(prefix))
    }
    if (raw.kind === "reaction") {
      const targetId =
        extractStanzaId(raw.targetMessageId) ?? raw.targetMessageId
      const key = `${normalizeWhatsAppJid(raw.chatJid)}:${targetId}:${raw.emoji}`
      const sentAt = this.sentReactions.get(key)
      return sentAt !== undefined && this.now() - sentAt < 10 * 60_000
    }
    // The bot never casts poll votes, so a poll_vote from the operator's account in own-number mode is always human input.
    if (raw.kind === "poll_vote") return false
    return false
  }

  async start(onEvent: (event: InboundEvent) => Promise<void>): Promise<void> {
    await this.queue.initPersistence()
    await this.driver.start(
      async (raw) => {
        const normalized = this.toInboundEvent(raw)
        if (!normalized) return
        await onEvent(normalized)
      },
      (code, reason) => {
        this.queue.classifyError(code, reason)
      }
    )
  }

  async stop(): Promise<void> {
    await this.driver.stop()
  }

  private trackSentId(
    chatJid: string,
    stanzaId: string,
    convKey: string,
    serializedId?: string
  ): void {
    this.sentMessageIds.add(stanzaId)
    this.rememberConvKey(chatJid, stanzaId, convKey)
    if (serializedId) {
      this.serializedIds.set(
        `${normalizeWhatsAppJid(chatJid)}:${stanzaId}`,
        serializedId
      )
      void this.database
        ?.run(
          "INSERT OR REPLACE INTO whatsapp_sent_ids (chat_jid, stanza_id, serialized_id, sent_at) VALUES (?, ?, ?, ?)",
          normalizeWhatsAppJid(chatJid),
          stanzaId,
          serializedId,
          this.now()
        )
        .catch(() => {})
    }
    if (this.sentMessageIds.size > MAX_TRACKED_MSG_IDS) {
      const oldest = this.sentMessageIds.values().next().value
      if (oldest) this.sentMessageIds.delete(oldest)
    }
  }

  private rememberConvKey(
    chatJid: string,
    stanzaId: string,
    convKey: string
  ): void {
    const key = `${normalizeWhatsAppJid(chatJid)}:${stanzaId}`
    this.messageToConvKey.set(key, convKey)
    if (this.messageToConvKey.size > MAX_TRACKED_MSG_IDS) {
      const oldest = this.messageToConvKey.keys().next().value
      if (oldest) this.messageToConvKey.delete(oldest)
    }
  }

  /**
   * Resolves a person's alias list into the native WhatsApp mention JID + `@<digits>` wire token.
   * Prefers phone-number JID (`<digits>@c.us` -> WAHA GOWS emits `@s.whatsapp.net`), falling back to `@lid`
   * for privacy-protected WhatsApp Community members whose phone numbers are hidden.
   */
  private static resolveMentionJid(
    aliases: readonly string[]
  ): { readonly jid: string; readonly token: string } | null {
    let pnDigits: string | null = null
    let lidDigits: string | null = null

    for (const raw of aliases) {
      const a = raw.trim().toLowerCase()
      if (!a) continue
      if (a.startsWith("wa:pn:")) {
        const jid = normalizeWhatsAppJid(a.slice("wa:pn:".length))
        const d = jid.split("@")[0]?.replace(/\D/g, "") ?? ""
        if (d.length >= 6) pnDigits = d
      } else if (a.startsWith("phone:")) {
        const d = a.slice("phone:".length).replace(/\D/g, "")
        if (d.length >= 6 && !pnDigits) pnDigits = d
      } else if (a.startsWith("wa:lid:")) {
        const jid = normalizeWhatsAppJid(a.slice("wa:lid:".length))
        const d = jid.split("@")[0]?.replace(/\D/g, "") ?? ""
        if (d.length >= 6) lidDigits = d
      } else if (a.endsWith("@c.us") || a.endsWith("@s.whatsapp.net")) {
        const d = a.split("@")[0]?.replace(/\D/g, "") ?? ""
        if (d.length >= 6 && !pnDigits) pnDigits = d
      } else if (a.endsWith("@lid")) {
        const d = a.split("@")[0]?.replace(/\D/g, "") ?? ""
        if (d.length >= 6 && !lidDigits) lidDigits = d
      }
    }

    if (pnDigits) return { jid: `${pnDigits}@c.us`, token: `@${pnDigits}` }
    if (lidDigits) return { jid: `${lidDigits}@lid`, token: `@${lidDigits}` }
    return null
  }

  private static applyNativeMentions(
    text: string,
    targets: readonly OutboundMentionTarget[] | undefined,
    legacyAliases: readonly string[] | undefined
  ): { readonly wireText: string; readonly mentionJids: string[] } {
    let wireText = text
    const mentionJids = new Set<string>()

    if (targets && targets.length > 0) {
      const ordered = [...targets].sort(
        (a, b) => b.placeholder.length - a.placeholder.length
      )
      for (const target of ordered) {
        const resolved = WhatsAppSurface.resolveMentionJid(target.aliases)
        if (!resolved) continue
        const escaped = target.placeholder.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        )
        const re = new RegExp(`(?<![\\w.])${escaped}(?![\\w])`, "gi")
        const replaced = wireText.replace(re, resolved.token)
        if (replaced !== wireText) {
          wireText = replaced
          mentionJids.add(resolved.jid)
        }
      }
    }

    if (legacyAliases && legacyAliases.length > 0) {
      for (const raw of legacyAliases) {
        const resolved = WhatsAppSurface.resolveMentionJid([raw])
        if (resolved) mentionJids.add(resolved.jid)
      }
    }

    return { wireText, mentionJids: [...mentionJids] }
  }

  private indexMessage(chatJid: string, msg: IndexedMsg): void {
    const key = `${normalizeWhatsAppJid(chatJid)}:${msg.messageId}`
    this.messageIndex.delete(key)
    this.messageIndex.set(key, msg)
    if (this.messageIndex.size > MAX_TRACKED_MSG_IDS) {
      const oldest = this.messageIndex.keys().next().value
      if (oldest) this.messageIndex.delete(oldest)
    }
  }

  private findObservedNameByAliases(
    chatJid: string,
    aliases: readonly string[]
  ): string | undefined {
    const map = this.observedMembers.get(normalizeWhatsAppJid(chatJid))
    if (!map || aliases.length === 0) return undefined
    const wanted = new Set(aliases.map((a) => a.toLowerCase()))
    for (const member of map.values()) {
      if (member.aliases.some((a) => wanted.has(a.toLowerCase()))) {
        return member.displayName
      }
    }
    return undefined
  }

  private stripOwnPrefix(text: string): string {
    const prefix = this.ownNumberMode?.replyPrefix.trim()
    if (!prefix) return text
    const trimmed = text.trimStart()
    if (!trimmed.startsWith(prefix)) return text
    return trimmed.slice(prefix.length).replace(/^[\s\n]+/, "")
  }

  private buildQuotedThread(
    chatJid: string,
    quotedId: string,
    raw: Extract<WhatsAppRawEvent, { kind: "message" }>,
    quotedBot: boolean
  ): QuotedMessageRef[] {
    const normChat = normalizeWhatsAppJid(chatJid)
    const chain: QuotedMessageRef[] = []
    const visited = new Set<string>()
    let cursor: string | undefined = quotedId

    while (
      cursor &&
      chain.length < MAX_QUOTED_THREAD_DEPTH &&
      !visited.has(cursor)
    ) {
      visited.add(cursor)
      const indexed = this.messageIndex.get(`${normChat}:${cursor}`)
      if (!indexed) break
      chain.unshift({
        messageId: indexed.messageId,
        senderName: indexed.senderName,
        text: indexed.text,
        isBot: indexed.isBot,
      })
      cursor = indexed.parentMessageId
    }

    if (chain.length === 0 && raw.quotedText) {
      const safeQuoted = containsCredential(raw.quotedText)
        ? "[redacted — contained credential]"
        : redactSecrets(
            quotedBot ? this.stripOwnPrefix(raw.quotedText) : raw.quotedText,
            this.knownSecrets
          )
            .trim()
            .slice(0, 400)
      if (safeQuoted) {
        const quotedAliases = raw.quotedSenderJid
          ? toEngineAliases([raw.quotedSenderJid])
          : []
        const senderName = quotedBot
          ? "Bot"
          : (raw.quotedSenderName ??
            this.findObservedNameByAliases(normChat, quotedAliases))
        chain.push({
          messageId: quotedId,
          ...(senderName ? { senderName } : {}),
          text: safeQuoted,
          isBot: quotedBot,
        })
      }
    }

    return chain
  }

  async sendMessage(message: OutboundMessage): Promise<{ messageId: string }> {
    const redactedText = redactSecrets(message.text, this.knownSecrets)
    const { wireText, mentionJids } = WhatsAppSurface.applyNativeMentions(
      redactedText,
      message.mentions,
      message.mentionAliases
    )
    const safeText = this.withReplyPrefix(wireText)
    const quoteTarget = message.quoteMessageId
      ? (this.serializedIds.get(
          `${normalizeWhatsAppJid(message.channelId)}:${message.quoteMessageId}`
        ) ?? message.quoteMessageId)
      : undefined

    const result = await this.queue.enqueue(
      message.channelId,
      async () => {
        try {
          return await this.driver.sendText({
            chatJid: message.channelId,
            text: safeText,
            quoteMessageId: quoteTarget,
            ...(mentionJids.length > 0 ? { mentions: mentionJids } : {}),
          })
        } finally {
          await this.driver
            .sendPresence?.(message.channelId, "paused")
            .catch(() => {})
        }
      },
      {
        beforeSend: async () => {
          await this.driver.sendPresence?.(message.channelId, "composing")
        },
      }
    )

    const normChat = normalizeWhatsAppJid(message.channelId)
    const parentConvKey = message.quoteMessageId
      ? (this.messageToConvKey.get(`${normChat}:${message.quoteMessageId}`) ??
        normChat)
      : normChat
    this.trackSentId(
      normChat,
      result.messageId,
      parentConvKey,
      result.serializedId
    )

    const bufferedText = redactedText.trim().slice(0, 400)
    const sentAt = this.now()
    if (bufferedText && !containsCredential(bufferedText)) {
      this.indexMessage(normChat, {
        messageId: result.messageId,
        senderName: "Bot",
        text: bufferedText,
        isBot: true,
        timestamp: sentAt,
        parentMessageId: message.quoteMessageId,
      })
      this.pushRecent(normChat, {
        messageId: result.messageId,
        senderName: "Bot",
        text: bufferedText,
        isBot: true,
        timestamp: sentAt,
      })
    }
    return { messageId: result.messageId }
  }

  async editMessage(edit: OutboundMessageEdit): Promise<{ messageId: string }> {
    const redactedEdit = redactSecrets(edit.text, this.knownSecrets)
    const safeText = this.withReplyPrefix(redactedEdit)
    const normChat = normalizeWhatsAppJid(edit.channelId)
    const targetId =
      this.serializedIds.get(`${normChat}:${edit.messageId}`) ?? edit.messageId

    if (this.driver.editText) {
      try {
        await this.queue.enqueue(
          edit.channelId,
          () =>
            this.driver.editText!({
              chatJid: edit.channelId,
              messageId: targetId,
              text: safeText,
            }),
          { skipJitter: true }
        )
        const existing = this.messageIndex.get(`${normChat}:${edit.messageId}`)
        if (existing && !containsCredential(redactedEdit)) {
          this.indexMessage(normChat, {
            ...existing,
            text: redactedEdit.trim().slice(0, 400),
          })
        }
        return { messageId: edit.messageId }
      } catch {
        // Fall back gracefully to sending a new message if WhatsApp refuses the edit window
      }
    }
    return this.sendMessage({ channelId: edit.channelId, text: edit.text })
  }

  async sendReaction(reaction: OutboundReaction): Promise<void> {
    const target =
      this.serializedIds.get(
        `${normalizeWhatsAppJid(reaction.channelId)}:${reaction.targetMessageId}`
      ) ?? reaction.targetMessageId
    if (this.ownNumberMode) {
      this.sentReactions.set(
        `${normalizeWhatsAppJid(reaction.channelId)}:${reaction.targetMessageId}:${reaction.emoji}`,
        this.now()
      )
      if (this.sentReactions.size > MAX_TRACKED_MSG_IDS) {
        const oldest = this.sentReactions.keys().next().value
        if (oldest) this.sentReactions.delete(oldest)
      }
    }
    await this.queue.enqueue(
      reaction.channelId,
      () =>
        this.driver.sendReaction({
          chatJid: reaction.channelId,
          targetMessageId: target,
          emoji: reaction.emoji,
        }),
      { skipJitter: false }
    )
  }

  async sendPoll(poll: OutboundPoll): Promise<{ messageId: string }> {
    if (!this.driver.sendPoll) {
      throw new Error(
        `WhatsApp driver '${this.driver.kind}' does not support polls.`
      )
    }
    const result = await this.queue.enqueue(poll.channelId, () =>
      this.driver.sendPoll!({
        chatJid: poll.channelId,
        question: redactSecrets(poll.question, this.knownSecrets),
        options: poll.options,
        selectableCount: poll.selectableCount,
      })
    )
    const normChat = normalizeWhatsAppJid(poll.channelId)
    this.trackSentId(normChat, result.messageId, normChat)
    return result
  }

  async sendLocation(
    location: OutboundLocation
  ): Promise<{ messageId: string }> {
    if (!this.driver.sendLocation) {
      throw new Error(
        `WhatsApp driver '${this.driver.kind}' does not support location pins.`
      )
    }
    const result = await this.queue.enqueue(location.channelId, () =>
      this.driver.sendLocation!({
        chatJid: location.channelId,
        latitude: location.latitude,
        longitude: location.longitude,
        title: location.title
          ? redactSecrets(location.title, this.knownSecrets)
          : undefined,
      })
    )
    const normChat = normalizeWhatsAppJid(location.channelId)
    this.trackSentId(normChat, result.messageId, normChat)
    return result
  }

  async sendCalendarEvent(
    event: OutboundCalendarEvent
  ): Promise<{ messageId: string }> {
    if (!this.driver.sendCalendarEvent) {
      throw new Error(
        `WhatsApp driver '${this.driver.kind}' does not support native calendar events.`
      )
    }
    const result = await this.queue.enqueue(event.channelId, () =>
      this.driver.sendCalendarEvent!({
        chatJid: event.channelId,
        name: redactSecrets(event.name, this.knownSecrets),
        description: event.description
          ? redactSecrets(event.description, this.knownSecrets)
          : undefined,
        startTimeSec: event.startTimeSec,
        endTimeSec: event.endTimeSec,
        locationName: event.locationName,
      })
    )
    const normChat = normalizeWhatsAppJid(event.channelId)
    this.trackSentId(normChat, result.messageId, normChat)
    return result
  }

  async pinMessage(input: {
    readonly channelId: string
    readonly messageId: string
    readonly durationSeconds?: number
  }): Promise<void> {
    if (!this.driver.pinMessage) return
    const normChat = normalizeWhatsAppJid(input.channelId)
    const targetId =
      this.serializedIds.get(`${normChat}:${input.messageId}`) ??
      input.messageId
    await this.queue.enqueue(
      input.channelId,
      () =>
        this.driver.pinMessage!({
          chatJid: input.channelId,
          messageId: targetId,
          durationSeconds: input.durationSeconds,
        }),
      { skipJitter: true }
    )
  }

  async unpinMessage(input: {
    readonly channelId: string
    readonly messageId: string
  }): Promise<void> {
    if (!this.driver.unpinMessage) return
    const normChat = normalizeWhatsAppJid(input.channelId)
    const targetId =
      this.serializedIds.get(`${normChat}:${input.messageId}`) ??
      input.messageId
    await this.queue.enqueue(
      input.channelId,
      () =>
        this.driver.unpinMessage!({
          chatJid: input.channelId,
          messageId: targetId,
        }),
      { skipJitter: true }
    )
  }

  async listParticipantNames(channelId: string): Promise<readonly string[]> {
    const driverNames =
      (await this.driver.listGroupParticipantNames?.(channelId)) ?? []
    const norm = normalizeWhatsAppJid(channelId)
    const out = new Set(driverNames)
    for (const m of this.observedMembers.get(norm)?.values() ?? []) {
      out.add(m.displayName)
    }
    return [...out]
  }

  async listMentionableUsers(channelId: string): Promise<
    readonly {
      readonly displayName: string
      readonly aliases: readonly string[]
    }[]
  > {
    const norm = normalizeWhatsAppJid(channelId)
    const map = this.observedMembers.get(norm)
    return map ? [...map.values()] : []
  }

  private pushRecent(chatJid: string, msg: BufferedMsg): void {
    const norm = normalizeWhatsAppJid(chatJid)
    const list = this.recentByChat.get(norm) ?? []
    list.push(msg)
    if (list.length > this.recentHistorySize) {
      list.splice(0, list.length - this.recentHistorySize)
    }
    this.recentByChat.set(norm, list)
  }

  private toInboundEvent(raw: WhatsAppRawEvent): InboundEvent | null {
    // Drop stale backlog messages on reconnect (when maxEventAgeMs > 0)
    if (
      this.maxEventAgeMs > 0 &&
      raw.timestamp > 0 &&
      this.now() - raw.timestamp > this.maxEventAgeMs
    ) {
      return null
    }

    const chatJid = normalizeWhatsAppJid(raw.chatJid)
    const isDm = !isGroupJid(chatJid)

    const selfJids = new Set(
      this.driver.getSelfJids().map(normalizeWhatsAppJid)
    )
    const senderNorms = raw.senderJids.map(normalizeWhatsAppJid)
    const fromSelf = raw.fromSelf === true
    if (fromSelf || senderNorms.some((jid) => selfJids.has(jid))) {
      // Anti-loop guard: never process the bot's own output. In own-number mode the operator's
      // own (non-bot) messages, reactions, and poll votes are human input and pass through.
      if (!this.ownNumberMode || this.isBotEcho(raw)) return null
    }

    if (isDm && raw.kind === "message") {
      this.queue.recordInboundDmContact(chatJid)
    }

    const senderAliases = toEngineAliases(raw.senderJids)
    const stanzaId = extractStanzaId(raw.messageId) ?? raw.messageId

    if (raw.kind === "reaction") {
      const targetId =
        extractStanzaId(raw.targetMessageId) ?? raw.targetMessageId
      const eventId = raw.providerEventId
        ? `wa:evt:${raw.providerEventId}`
        : `wa:react:${chatJid}:${targetId}:${senderAliases[0] ?? "anon"}:${raw.emoji}`
      return {
        eventId,
        surface: this.kind,
        kind: "reaction",
        channelId: chatJid,
        isDirectMessage: isDm,
        conversationKey:
          this.messageToConvKey.get(`${chatJid}:${targetId}`) ??
          `${chatJid}:${targetId}`,
        senderAliases,
        senderName: raw.senderName,
        messageId: stanzaId,
        targetMessageId: targetId,
        text: "",
        reaction: raw.emoji,
        timestamp: raw.timestamp,
      }
    }

    if (raw.kind === "poll_vote") {
      const targetId =
        extractStanzaId(raw.targetMessageId) ?? raw.targetMessageId
      const eventId = raw.providerEventId
        ? `wa:evt:${raw.providerEventId}`
        : `wa:poll:${chatJid}:${targetId}:${senderAliases[0] ?? "anon"}:${raw.selectedOptions.join(",")}`
      return {
        eventId,
        surface: this.kind,
        kind: "poll_vote",
        channelId: chatJid,
        isDirectMessage: isDm,
        conversationKey:
          this.messageToConvKey.get(`${chatJid}:${targetId}`) ??
          `${chatJid}:${targetId}`,
        senderAliases,
        senderName: raw.senderName,
        messageId: stanzaId,
        targetMessageId: targetId,
        text: raw.selectedOptions.join(", "),
        pollOptions: raw.selectedOptions,
        timestamp: raw.timestamp,
      }
    }

    const mentionedJids = (raw.mentionedJids ?? []).map(normalizeWhatsAppJid)
    // In own-number mode, @-mentioning or quoting the account addresses the human, not the bot.
    const mentionedByJid =
      !this.ownNumberMode && mentionedJids.some((jid) => selfJids.has(jid))
    const mentionedByText =
      this.triggerPatterns.some((pattern) => pattern.test(raw.text)) ||
      (this.ownNumberMode !== undefined &&
        this.leadingTriggerPatterns.some((pattern) => pattern.test(raw.text)))
    const quotedId = raw.quotedMessageId
      ? (extractStanzaId(raw.quotedMessageId) ?? raw.quotedMessageId)
      : undefined
    const ownPrefix = this.ownNumberMode?.replyPrefix.trim()
    const quotedOwnPrefix = Boolean(
      ownPrefix &&
      raw.quotedText?.trimStart().startsWith(ownPrefix) &&
      (!raw.quotedSenderJid ||
        selfJids.has(normalizeWhatsAppJid(raw.quotedSenderJid)))
    )
    const quotedBot =
      (quotedId !== undefined && this.sentMessageIds.has(quotedId)) ||
      quotedOwnPrefix ||
      (!this.ownNumberMode &&
        raw.quotedSenderJid !== undefined &&
        selfJids.has(normalizeWhatsAppJid(raw.quotedSenderJid)))

    const priorRecent = [...(this.recentByChat.get(chatJid) ?? [])]
    if (raw.senderName && senderAliases.length > 0) {
      const cleanName = raw.senderName.trim()
      if (cleanName && cleanName.toLowerCase() !== "member") {
        let map = this.observedMembers.get(chatJid)
        if (!map) {
          map = new Map()
          this.observedMembers.set(chatJid, map)
        }
        const key = cleanName.toLowerCase()
        const prev = map.get(key)
        const merged = [
          ...new Set([...(prev?.aliases ?? []), ...senderAliases]),
        ]
        map.set(key, { displayName: cleanName, aliases: merged })
      }
    }

    const quotedThread = quotedId
      ? this.buildQuotedThread(chatJid, quotedId, raw, quotedBot)
      : []
    const quotedMessage = quotedThread.at(-1)

    const resolvedSenderName =
      raw.senderName?.trim() ||
      this.findObservedNameByAliases(chatJid, senderAliases) ||
      "Member"

    // Never buffer or index a message containing a raw credential (prevents leaking to ambient triage or prompts)
    if (!containsCredential(raw.text)) {
      const safeInbound = redactSecrets(raw.text, this.knownSecrets)
        .trim()
        .slice(0, 400)
      this.indexMessage(chatJid, {
        messageId: stanzaId,
        senderName: resolvedSenderName,
        text: safeInbound,
        isBot: false,
        timestamp: raw.timestamp,
        parentMessageId: quotedId,
      })
      this.pushRecent(chatJid, {
        messageId: stanzaId,
        senderName: resolvedSenderName,
        text: safeInbound,
        isBot: false,
        timestamp: raw.timestamp,
      })
    }

    // Walk quoted replies back to their original conversation root so multi-hop replies retain history!
    const conversationKey = quotedId
      ? (this.messageToConvKey.get(`${chatJid}:${quotedId}`) ?? chatJid)
      : chatJid
    this.rememberConvKey(chatJid, stanzaId, conversationKey)

    const eventId = raw.providerEventId
      ? `wa:evt:${raw.providerEventId}`
      : `wa:msg:${chatJid}:${stanzaId}`
    return {
      eventId,
      surface: this.kind,
      kind: "message",
      channelId: chatJid,
      isDirectMessage: isDm,
      conversationKey,
      senderAliases,
      senderName: raw.senderName,
      messageId: stanzaId,
      targetMessageId: quotedId,
      text: raw.text,
      mentionedBot: mentionedByJid || mentionedByText,
      quotedBot,
      ...(quotedMessage ? { quotedMessage } : {}),
      ...(quotedThread.length > 0 ? { quotedThread } : {}),
      recentMessages: priorRecent,
      timestamp: raw.timestamp,
    }
  }
}
