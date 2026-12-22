import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys"
import pino from "pino"
import {
  normalizeWhatsAppJid,
  type WhatsAppDriver,
  type WhatsAppRawEvent,
  type WhatsAppSendPollInput,
  type WhatsAppSendReactionInput,
  type WhatsAppSendTextInput,
} from "./types.ts"

export type BaileysDriverOptions = {
  /** Directory to persist multi-device auth credentials (keep gitignored & backed up). */
  readonly authDir: string
  readonly onQr?: (qr: string) => void
  readonly logLevel?: "silent" | "error" | "warn" | "info"
}

function extractTextFromWAMessage(msg: WAMessage): string {
  const m = normalizeMessageContent(msg.message)
  if (!m) return ""
  if (m.conversation) return m.conversation
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text
  if (m.imageMessage?.caption) return m.imageMessage.caption
  if (m.videoMessage?.caption) return m.videoMessage.caption
  return ""
}

/**
 * Experimental `@whiskeysockets/baileys` v7 linked-device WebSocket driver.
 * Recommended default for Day 1 is `WahaDriver` (GOWS/whatsmeow).
 * Hardened against: 428 reconnects, 440 connectionReplaced stop, listener exception crashes,
 * ephemeral/disappearing message unwrapping, and single-path reaction handling.
 */
export class BaileysDriver implements WhatsAppDriver {
  readonly kind = "baileys"

  private socket: WASocket | null = null
  private selfJids: string[] = []
  private stopping = false
  private reconnectAttempts = 0
  private onEvent?: (event: WhatsAppRawEvent) => Promise<void>
  private onHealthError?: (code: number | undefined, reason: string) => void
  private readonly messageCache = new Map<string, WAMessage>()

  constructor(private readonly options: BaileysDriverOptions) {}

  getSelfJids(): readonly string[] {
    return this.selfJids
  }

  isReady(): boolean {
    return this.socket !== null && this.selfJids.length > 0
  }

  async start(
    onEvent: (event: WhatsAppRawEvent) => Promise<void>,
    onHealthError?: (code: number | undefined, reason: string) => void
  ): Promise<void> {
    this.stopping = false
    this.reconnectAttempts = 0
    this.onEvent = onEvent
    this.onHealthError = onHealthError
    await this.connect()
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.socket?.end(undefined)
    this.socket = null
  }

  private async connect(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(
      this.options.authDir
    )
    const { version } = await fetchLatestBaileysVersion()
    const logger = pino({ level: this.options.logLevel ?? "silent" })

    const sock = makeWASocket({
      version,
      auth: state,
      logger: logger as any,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async (key) => {
        if (!key.id) return undefined
        return this.messageCache.get(key.id)?.message ?? undefined
      },
    })
    this.socket = sock

    sock.ev.on("creds.update", () => {
      void Promise.resolve(saveCreds()).catch((err) =>
        console.error("[baileys] saveCreds failed:", err)
      )
    })

    sock.ev.on("connection.update", (update) => {
      if (update.qr) {
        if (this.options.onQr) {
          this.options.onQr(update.qr)
        } else {
          console.log(
            "[baileys] Scan QR in WhatsApp -> Linked Devices (set onQr to render safely)."
          )
        }
      }
      if (update.connection === "open") {
        this.reconnectAttempts = 0
        const jids: string[] = []
        if (sock.user?.id) jids.push(normalizeWhatsAppJid(sock.user.id))
        if (sock.user?.lid) jids.push(normalizeWhatsAppJid(sock.user.lid))
        this.selfJids = jids
      }
      if (update.connection === "close" && !this.stopping) {
        const statusCode = (
          update.lastDisconnect?.error as
            { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode
        const message =
          update.lastDisconnect?.error?.message ?? "connection_closed"

        // Stop permanently on loggedOut (401), connectionReplaced (440), forbidden (403), or 463/475.
        // Reconnect with exponential backoff on transient codes like 428 (connectionClosed).
        if (
          statusCode === DisconnectReason.loggedOut ||
          statusCode === DisconnectReason.connectionReplaced ||
          statusCode === 403 ||
          statusCode === 463 ||
          statusCode === 475
        ) {
          this.onHealthError?.(statusCode, message)
          return
        }
        this.reconnectAttempts += 1
        const delayMs = Math.min(
          60_000,
          2_000 * 2 ** Math.min(5, this.reconnectAttempts - 1)
        )
        setTimeout(() => {
          if (!this.stopping)
            void this.connect().catch((err) =>
              console.error("[baileys] reconnect failed:", err)
            )
        }, delayMs)
      }
    })

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" || !this.onEvent) return
      void (async () => {
        for (const msg of messages) {
          try {
            if (!msg.key?.remoteJid || !msg.key.id || msg.key.fromMe) continue
            this.cacheMessage(msg)

            const normalized = normalizeMessageContent(msg.message)
            if (!normalized || normalized.reactionMessage) continue // handled exclusively by messages.reaction

            const text = extractTextFromWAMessage(msg)
            if (!text) continue

            const chatJid = msg.key.remoteJid
            const senderJids = [
              msg.key.participant ?? "",
              msg.key.participantAlt ?? "",
              !chatJid.endsWith("@g.us") ? chatJid : "",
              !chatJid.endsWith("@g.us") ? (msg.key.remoteJidAlt ?? "") : "",
            ].filter(Boolean)

            const ctxInfo =
              normalized.extendedTextMessage?.contextInfo ??
              normalized.imageMessage?.contextInfo ??
              normalized.videoMessage?.contextInfo

            await this.onEvent?.({
              kind: "message",
              chatJid,
              messageId: msg.key.id,
              senderJids,
              senderName: msg.pushName ?? undefined,
              text,
              quotedMessageId: ctxInfo?.stanzaId ?? undefined,
              quotedSenderJid: ctxInfo?.participant ?? undefined,
              mentionedJids: ctxInfo?.mentionedJid ?? undefined,
              timestamp:
                Number(msg.messageTimestamp ?? Math.floor(Date.now() / 1000)) *
                1000,
            })
          } catch (error) {
            console.error(
              "[baileys] message handler error:",
              error instanceof Error ? error.message : String(error)
            )
          }
        }
      })()
    })

    sock.ev.on("messages.reaction", (reactions) => {
      if (!this.onEvent) return
      void (async () => {
        for (const item of reactions) {
          try {
            const chatJid = item.key.remoteJid
            const targetId = item.key.id
            const emoji = item.reaction.text
            if (!chatJid || !targetId || !emoji) continue
            const rKey = item.reaction.key
            if (rKey?.fromMe) continue
            const senderJids = [
              rKey?.participant ?? "",
              (rKey as { participantAlt?: string } | undefined)
                ?.participantAlt ?? "",
              !chatJid.endsWith("@g.us") ? chatJid : "",
            ].filter(Boolean)
            await this.onEvent?.({
              kind: "reaction",
              chatJid,
              messageId: rKey?.id ?? `${targetId}:react:${emoji}`,
              targetMessageId: targetId,
              senderJids,
              emoji,
              timestamp: Date.now(),
            })
          } catch (error) {
            console.error(
              "[baileys] reaction handler error:",
              error instanceof Error ? error.message : String(error)
            )
          }
        }
      })()
    })
  }

  private cacheMessage(msg: WAMessage): void {
    const id = msg.key?.id
    if (!id) return
    this.messageCache.set(id, msg)
    if (this.messageCache.size > 500) {
      const oldest = this.messageCache.keys().next().value
      if (oldest) this.messageCache.delete(oldest)
    }
  }

  async sendText(input: WhatsAppSendTextInput): Promise<{ messageId: string }> {
    if (!this.socket) throw new Error("Baileys socket is not connected.")
    const quoted = input.quoteMessageId
      ? this.messageCache.get(input.quoteMessageId)
      : undefined
    const sent = await this.socket.sendMessage(
      input.chatJid,
      {
        text: input.text,
        ...(input.mentions?.length ? { mentions: [...input.mentions] } : {}),
      },
      quoted ? { quoted } : undefined
    )
    if (sent) this.cacheMessage(sent)
    const id = sent?.key?.id
    if (!id) throw new Error("Baileys sendMessage returned no message ID.")
    return { messageId: id }
  }

  async sendReaction(input: WhatsAppSendReactionInput): Promise<void> {
    if (!this.socket) throw new Error("Baileys socket is not connected.")
    const cached = this.messageCache.get(input.targetMessageId)
    await this.socket.sendMessage(input.chatJid, {
      react: {
        text: input.emoji,
        key: cached?.key ?? {
          remoteJid: input.chatJid,
          id: input.targetMessageId,
          fromMe: false,
        },
      },
    })
  }

  async sendPoll(input: WhatsAppSendPollInput): Promise<{ messageId: string }> {
    if (!this.socket) throw new Error("Baileys socket is not connected.")
    const sent = await this.socket.sendMessage(input.chatJid, {
      poll: {
        name: input.question,
        values: [...input.options],
        selectableCount: input.selectableCount ?? 1,
      },
    })
    if (sent) this.cacheMessage(sent)
    const id = sent?.key?.id
    if (!id) throw new Error("Baileys sendPoll returned no message ID.")
    return { messageId: id }
  }

  async sendPresence(
    chatJid: string,
    state: "composing" | "paused"
  ): Promise<void> {
    if (!this.socket) return
    await this.socket.sendPresenceUpdate(state, chatJid)
  }

  async listGroupParticipantNames(chatJid: string): Promise<readonly string[]> {
    if (!this.socket || !chatJid.endsWith("@g.us")) return []
    try {
      const meta = await this.socket.groupMetadata(chatJid)
      return meta.participants
        .map((p) => (p.notify ?? p.name ?? "").trim().split(/\s+/)[0] ?? "")
        .filter(Boolean)
    } catch {
      return []
    }
  }
}
