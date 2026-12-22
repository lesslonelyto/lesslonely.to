export type Role =
  "admin" | "organizer" | "vibe_checker" | "member" | "guest" | (string & {})

export type ChannelMode =
  "ops" | "proactive" | "mention_only" | "announcements" | "silent"

export type ChannelPolicy = {
  readonly channelId: string
  readonly name?: string
  readonly mode: ChannelMode
  /** Roles permitted to interact / trigger mutating actions in `ops` channels. Required when `mode === "ops"`. */
  readonly allowedRoles?: readonly Role[]
  /** Explicit opt-in for `ops_private` memory in an `ops` channel (default false). Rejected on non-ops channels. */
  readonly allowOpsMemory?: boolean
  /** In `ops` channels, require `@bot` mention or quoting a bot reply (default true). */
  readonly requireMention?: boolean
  /** Optional custom channel instructions appended to the prompt. */
  readonly instructions?: string
}

export type PersonRecord = {
  readonly id: string
  readonly displayName: string
  readonly roles: readonly Role[]
  readonly aliases: readonly string[]
  readonly metadata?: Record<string, unknown>
}

export type InboundEventKind = "message" | "reaction" | "poll_vote" | "system"

export type QuotedMessageRef = {
  readonly messageId: string
  readonly senderName?: string
  readonly text: string
  readonly isBot?: boolean
}

export type InboundEvent = {
  /** Globally unique idempotency key for atomic admission. */
  readonly eventId: string
  readonly surface: string
  readonly kind: InboundEventKind
  readonly channelId: string
  readonly isDirectMessage: boolean
  /** Logical thread/conversation anchor (root message ID when quoted, or channel ID for flat chat). */
  readonly conversationKey: string
  /** Raw surface sender identifier(s), e.g. both `@lid` and `@s.whatsapp.net` when available. */
  readonly senderAliases: readonly string[]
  readonly senderName?: string
  /** Normalized bare stanza ID of this message on the surface. */
  readonly messageId: string
  /** Normalized bare target message ID for replies, reactions, or poll votes. */
  readonly targetMessageId?: string
  readonly text: string
  /** Emoji for `reaction` events, or selected option label(s) for `poll_vote`. */
  readonly reaction?: string
  readonly pollOptions?: readonly string[]
  readonly mentionedBot?: boolean
  readonly quotedBot?: boolean
  /** Exact quoted message when the user swiped-to-reply on a specific message. */
  readonly quotedMessage?: QuotedMessageRef
  /** Chronological reply chain leading up to and including `quotedMessage` (up to 4 hops). */
  readonly quotedThread?: readonly QuotedMessageRef[]
  /** Recent prior messages in the channel for ambient room-reading & context. */
  readonly recentMessages?: readonly {
    readonly messageId?: string
    readonly senderName: string
    readonly text: string
    readonly isBot?: boolean
    readonly timestamp: number
  }[]
  readonly timestamp: number
}

export type OutboundMentionTarget = {
  /** Literal `@Name` token in `text` to replace with the surface's native mention syntax. */
  readonly placeholder: string
  readonly displayName: string
  readonly aliases: readonly string[]
}

export type OutboundMessage = {
  readonly channelId: string
  readonly text: string
  readonly quoteMessageId?: string
  readonly mentionAliases?: readonly string[]
  /** Structured `@Name` mentions to render natively on surfaces that require JID/ID substitution (e.g. WhatsApp). */
  readonly mentions?: readonly OutboundMentionTarget[]
}

export type OutboundReaction = {
  readonly channelId: string
  readonly targetMessageId: string
  readonly emoji: string
}

export type OutboundPoll = {
  readonly channelId: string
  readonly question: string
  readonly options: readonly string[]
  readonly selectableCount?: number
}

export type OutboundMessageEdit = {
  readonly channelId: string
  readonly messageId: string
  readonly text: string
}

export type OutboundCalendarEvent = {
  readonly channelId: string
  readonly name: string
  readonly description?: string
  readonly startTimeSec: number
  readonly endTimeSec?: number
  readonly locationName?: string
}

export type OutboundLocation = {
  readonly channelId: string
  readonly latitude: number
  readonly longitude: number
  readonly title?: string
}

export interface SurfaceAdapter {
  readonly kind: string
  start?(onEvent: (event: InboundEvent) => Promise<void>): Promise<void>
  stop?(): Promise<void>
  sendMessage(message: OutboundMessage): Promise<{ messageId: string }>
  /** Optional: edit a previously sent bot message in place (falls back to sendMessage when unavailable). */
  editMessage?(edit: OutboundMessageEdit): Promise<{ messageId: string }>
  sendReaction(reaction: OutboundReaction): Promise<void>
  sendPoll?(poll: OutboundPoll): Promise<{ messageId: string }>
  /** Optional: send a native tappable map pin (e.g. WhatsApp Location). */
  sendLocation?(location: OutboundLocation): Promise<{ messageId: string }>
  /** Optional: post a native RSVP calendar event card (e.g. WhatsApp Events). */
  sendCalendarEvent?(
    event: OutboundCalendarEvent
  ): Promise<{ messageId: string }>
  /** Optional: pin a message in a channel (durationSeconds defaults to 7 days on WhatsApp). */
  pinMessage?(input: {
    readonly channelId: string
    readonly messageId: string
    readonly durationSeconds?: number
  }): Promise<void>
  unpinMessage?(input: {
    readonly channelId: string
    readonly messageId: string
  }): Promise<void>
  listParticipantNames?(channelId: string): Promise<readonly string[]>
  /** Optional: return known group participants with their surface aliases for native `@Name` tagging. */
  listMentionableUsers?(channelId: string): Promise<
    readonly {
      readonly displayName: string
      readonly aliases: readonly string[]
    }[]
  >
}

export type ToolScope = "public" | "ops"

export type ToolExecutionContext = {
  readonly person: PersonRecord
  readonly channel: ChannelPolicy
  readonly event: InboundEvent
  readonly surface: SurfaceAdapter
}

export type EngineTool<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
> = {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  /** `public` tools can run in any allowed group; `ops` tools only run in `ops` channels by authorized roles. */
  readonly scope: ToolScope
  /** Optional explicit role list required to invoke this tool (enforced in code, never prompt-only). */
  readonly requiredRoles?: readonly Role[]
  readonly mutating?: boolean
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<unknown>
}

export type ToolPack = {
  readonly name: string
  readonly description?: string
  readonly tools: readonly EngineTool<any>[]
}

export type ModelTier = "quick" | "standard" | "deep"

export type ModelTurnRequest = {
  readonly tier: ModelTier
  readonly systemPrompt: string
  readonly conversationHistory: readonly {
    readonly role: "user" | "assistant"
    readonly text: string
  }[]
  readonly userMessage: string
  readonly tools: readonly EngineTool<any>[]
  readonly context: ToolExecutionContext
}

export type ModelTurnResponse = {
  readonly text: string
  readonly toolCallsMade: readonly string[]
}

export interface ModelRunner {
  validateRoutes?(options?: { readonly checkAuth?: boolean }): Promise<void>
  runTurn(request: ModelTurnRequest): Promise<ModelTurnResponse>
  classifyAmbient?(input: {
    readonly channelName: string
    readonly recentMessages: readonly string[]
    readonly candidateMessage: string
  }): Promise<{
    readonly shouldReply: boolean
    readonly confidence: number
    readonly reason: string
  }>
}
