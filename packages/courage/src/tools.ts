import type { AgentEngine, EngineTool, ToolPack } from "@agent-engine/core"
import {
  buildMorningOrganizerBrief,
  buildWeekendEventsDigest,
} from "./feeds.ts"
import type {
  FeatureRequestBuildPayload,
  FeatureRequestsKanbanClient,
} from "./kanban.ts"
import type {
  GetInvolvedSubmission,
  LessLonelyNotionClient,
  NotionEventSummary,
  NotionHostSummary,
} from "./notion-client.ts"
import {
  formatTorontoTime,
  startOfTorontoDay,
  type EventQueryOptions,
  type LessLonelyPostgresClient,
} from "./postgres-client.ts"
import { VIBE_CHECK_POLL_OPTIONS } from "./submissions.ts"

export type VibeCheckApprovalPayload = {
  readonly applicantName: string
  readonly applicantEmail?: string
  readonly notionPageId?: string
  readonly targetStatus?: "Vibe Passed" | "Vibe Failed"
  readonly notes?: string
}

export type KanbanWriteMode = "read_only" | "create_only" | "full"
export type VibeCheckWriteMode = "read_only" | "full"

export type LessLonelyToolPackDeps = {
  readonly engine: AgentEngine
  readonly postgres?: LessLonelyPostgresClient
  readonly notion?: LessLonelyNotionClient
  /** Optional separate Notion client for Get Involved vibe checks (e.g. a private Notion Sandbox copy). */
  readonly vibeCheckNotion?: LessLonelyNotionClient
  /** Sign-up queue summary for the organizer brief. */
  readonly signUpsSection?: () => Promise<string>
  /** Who decided a sign-up and when, or null while it is waiting. */
  readonly signUpDone?: (pageId: string) => Promise<string | null>
  /** Hands a sign-up back so someone else can take it. */
  readonly signUpRelease?: (pageId: string) => Promise<string>
  readonly kanban?: FeatureRequestsKanbanClient
  /**
   * What the bot may change on the Kanban board (default `read_only`):
   * - `read_only`: inspect/list only
   * - `create_only`: also create new cards (never edits existing ones)
   * - `full`: also move/edit existing cards
   */
  readonly kanbanWriteMode?: KanbanWriteMode
  /** Whether 👍 on vibe-check proposals may PATCH Notion (`full`) or record dry-run approval only (`read_only`). */
  readonly vibeCheckWriteMode?: VibeCheckWriteMode
  /** Enable public `search_events`, `list_hosts`, & `list_event_series` tools (default false for Stage 1 admin-only pilot). */
  readonly enablePublicEventTools?: boolean
  /** Enable read-only `#ops` vibe-check queue (`vibe_check_summary`, `list_vibe_checks`) and `audit_events` tools (default false). */
  readonly enableVibeCheckReadTools?: boolean
  /** Enable `#ops` vibe-check write/approval proposal tool (default false for Stage 1 Kanban pilot). */
  readonly enableVibeCheckTools?: boolean
  /** Enable `check_notion_schema` tool (default false unless calendar Notion token is wired). */
  readonly enableSchemaCheckTool?: boolean
  /** Kanban status to set when an admin approves a Stage 2 build (only used when `onFeatureBuildApproved` is wired). */
  readonly kanbanInProgressStatus?: string
  /** Optional Stage 2 hook: enqueue an async GitHub PR build job on 👍 approval. */
  readonly onFeatureBuildApproved?: (
    payload: FeatureRequestBuildPayload,
    approverName: string
  ) => Promise<{
    readonly summary: string
    readonly prUrl?: string
    readonly previewUrl?: string
    readonly nextStatus?: string
    readonly silent?: boolean
  }>
  /** Optional Stage 2 hook: list recent PR worker jobs for `#ops` visibility. */
  readonly listPrJobs?: () => Promise<readonly Record<string, unknown>[]>
  /** Optional Stage 2 hook: inspect a single PR worker job including full attempt trace & redacted logs. */
  readonly inspectPrJob?: (
    jobId: string
  ) => Promise<Record<string, unknown> | null>
  /** Optional Stage 2 hook: retry a previous PR worker job with optional human guidance. */
  readonly retryPrJob?: (
    jobId: string,
    requestedBy: string,
    guidance?: string
  ) => Promise<Record<string, unknown>>
  /** Notion status property name/value used when approving an applicant page. */
  readonly approvalStatusProperty?: string
  readonly approvalStatusType?: "status" | "select"
  readonly approvalStatusValue?: string
  readonly approvalNotesProperty?: string
  /** Optional callback (e.g. Resend welcome email) run after applicant approval succeeds. */
  readonly onApplicantApproved?: (
    payload: VibeCheckApprovalPayload,
    approverName: string
  ) => Promise<string | void>
}

type ExtendedEventRange =
  "today" | "weekend" | "week" | "upcoming" | "past" | "all"

type ExtendedEventFilter = {
  readonly query?: string
  readonly category?: string
  readonly host?: string
  readonly eventType?: "In-Person" | "Virtual"
  readonly range?: ExtendedEventRange
  readonly freeOnly?: boolean
  readonly limit?: number
  readonly now?: Date
}

function parseEventStart(startsAt: string | null): Date | null {
  if (!startsAt) return null
  return /^\d{4}-\d{2}-\d{2}$/.test(startsAt)
    ? startOfTorontoDay(new Date(`${startsAt}T17:00:00Z`))
    : new Date(startsAt)
}

function getTorontoWeekendBounds(now: Date): { start: Date; end: Date } {
  const today = startOfTorontoDay(now)
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Toronto",
    weekday: "short",
  }).format(now)
  const offsetToSat: Record<string, number> = {
    Mon: 5,
    Tue: 4,
    Wed: 3,
    Thu: 2,
    Fri: 1,
    Sat: 0,
    Sun: -1,
  }
  const delta = offsetToSat[weekday] ?? 0
  const satStart = startOfTorontoDay(
    new Date(today.getTime() + delta * 24 * 60 * 60_000 + 4 * 3600_000)
  )
  // Friday 5pm Toronto (for Friday evening events) through end of Sunday
  const friEvening = new Date(satStart.getTime() - 7 * 3600_000)
  const monStart = startOfTorontoDay(
    new Date(satStart.getTime() + 2 * 24 * 60 * 60_000 + 4 * 3600_000)
  )
  return { start: weekday === "Fri" ? friEvening : satStart, end: monStart }
}

function filterNotionEvents(
  events: readonly (NotionEventSummary & {
    readonly hosts: readonly string[]
  })[],
  opts: ExtendedEventFilter
): (NotionEventSummary & { readonly hosts: readonly string[] })[] {
  const now = opts.now ?? new Date()
  const dayStart = startOfTorontoDay(now)
  const range = opts.range ?? "upcoming"
  const q = opts.query?.trim().toLowerCase()
  const cat = opts.category?.trim().toLowerCase()
  const hostQ = opts.host?.trim().toLowerCase()
  const typeQ = opts.eventType?.trim().toLowerCase()
  const weekend = range === "weekend" ? getTorontoWeekendBounds(now) : null

  const filtered = events.filter((ev) => {
    if (range !== "past" && range !== "all" && !ev.url) return false
    const start = parseEventStart(ev.startsAt)
    if (
      range === "today" &&
      (!start ||
        start < dayStart ||
        start.getTime() >= dayStart.getTime() + 24 * 60 * 60_000)
    ) {
      return false
    }
    if (
      range === "weekend" &&
      weekend &&
      (!start || start < weekend.start || start >= weekend.end)
    ) {
      return false
    }
    if (
      range === "week" &&
      (!start ||
        start < dayStart ||
        start.getTime() >= dayStart.getTime() + 7 * 24 * 60 * 60_000)
    ) {
      return false
    }
    if (range === "upcoming" && start && start < dayStart) {
      return false
    }
    if (range === "past" && (!start || start >= dayStart)) {
      return false
    }
    if (opts.freeOnly && ((ev.priceMin ?? 0) > 0 || (ev.priceMax ?? 0) > 0)) {
      return false
    }
    if (q) {
      const hay =
        `${ev.name} ${ev.description} ${ev.placeName ?? ""} ${ev.hosts.join(" ")} ${ev.categories.join(" ")}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    if (
      cat &&
      !ev.categories.some(
        (c) => c.toLowerCase() === cat || c.toLowerCase().includes(cat)
      )
    ) {
      return false
    }
    if (hostQ && !ev.hosts.some((h) => h.toLowerCase().includes(hostQ))) {
      return false
    }
    if (typeQ && (ev.type ?? "").toLowerCase() !== typeQ) {
      return false
    }
    return true
  })

  if (range === "past") {
    filtered.sort((a, b) => (b.startsAt ?? "").localeCompare(a.startsAt ?? ""))
  } else {
    filtered.sort((a, b) =>
      (a.startsAt ?? "9999").localeCompare(b.startsAt ?? "9999")
    )
  }
  return filtered.slice(0, Math.max(1, Math.min(25, opts.limit ?? 10)))
}

/**
 * Registers only the proposal handlers whose backing capability is actually enabled.
 */
export function registerLessLonelyProposalHandlers(
  deps: LessLonelyToolPackDeps
): void {
  if (deps.enableVibeCheckTools) {
    deps.engine.proposals.registerHandler<VibeCheckApprovalPayload>(
      "vibe_check_approval",
      async (proposal, approver) => {
        const actions: string[] = []
        const payload = proposal.payload
        const targetStatus =
          payload.targetStatus ?? deps.approvalStatusValue ?? "Vibe Passed"
        const vcClient = deps.vibeCheckNotion ?? deps.notion
        const allowNotionWrite = deps.vibeCheckWriteMode !== "read_only"

        if (allowNotionWrite && vcClient && payload.notionPageId) {
          await vcClient.updatePageApproval({
            pageId: payload.notionPageId,
            statusPropertyName: deps.approvalStatusProperty ?? "Status",
            statusPropertyType: deps.approvalStatusType ?? "status",
            statusValue: targetStatus,
            notesPropertyName: deps.approvalNotesProperty,
            notes: [
              `${targetStatus} by ${approver.displayName} via #ops`,
              payload.notes ? `Notes: ${payload.notes}` : "",
            ]
              .filter(Boolean)
              .join(" | "),
            expectedDataSourceId: deps.vibeCheckNotion
              ? vcClient.getInvolvedDataSourceId
              : undefined,
          })
          actions.push(`updated Notion status to ${targetStatus}`)
        }

        if (deps.onApplicantApproved) {
          const note = await deps.onApplicantApproved(
            payload,
            approver.displayName
          )
          actions.push(note || "sent welcome notification")
        }

        return {
          summary:
            actions.length > 0
              ? `${payload.applicantName}: ${actions.join(", ")}.`
              : `${payload.applicantName}: ${targetStatus} recorded (read-only mode — Notion unchanged).`,
        }
      }
    )
  }

  if (deps.kanban) {
    deps.engine.proposals.registerHandler<FeatureRequestBuildPayload>(
      "feature_request_build",
      async (proposal, approver) => {
        const payload = proposal.payload

        // Stage 2: PR worker attached -> enqueue async job (and move to In Progress only when kanbanWriteMode === 'full')
        if (deps.onFeatureBuildApproved) {
          if (deps.kanbanWriteMode === "full") {
            const inProgress = deps.kanbanInProgressStatus ?? "In progress"
            await deps.kanban!.updateCard({
              pageId: payload.pageId,
              status: inProgress,
            })
          }
          const result = await deps.onFeatureBuildApproved(
            payload,
            approver.displayName
          )
          if (
            deps.kanbanWriteMode === "full" &&
            (result.prUrl || result.previewUrl || result.nextStatus)
          ) {
            await deps.kanban!.updateCard({
              pageId: payload.pageId,
              status: result.nextStatus,
              prUrl: result.prUrl,
              previewUrl: result.previewUrl,
            })
          }
          return { summary: result.summary, silent: result.silent }
        }

        // Stage 1: truthful confirmation without moving card to a fake "In Progress" build state
        return {
          summary: `Approval recorded for *${payload.title}* (no build runner attached yet).\n${payload.notionUrl}`,
        }
      }
    )
  }
}

/**
 * Creates a strictly capability-scoped `lesslonely` ToolPack:
 * only registers tools whose backing integration & feature flag are enabled.
 */
export function createLessLonelyToolPack(
  deps: LessLonelyToolPackDeps
): ToolPack {
  const tools: EngineTool<any>[] = []

  if (deps.enablePublicEventTools && (deps.postgres || deps.notion)) {
    const queryEvents = async (opts: ExtendedEventFilter) => {
      // Postgres client supports today/week/upcoming/all; use Notion for past/weekend/host/eventType or when Postgres is not configured
      if (
        deps.postgres &&
        !opts.host &&
        !opts.eventType &&
        opts.range !== "past" &&
        opts.range !== "weekend"
      ) {
        return deps.postgres.searchEvents(opts as EventQueryOptions)
      }
      if (!deps.notion) {
        return deps.postgres!.searchEvents({
          query: opts.query,
          category: opts.category,
          range:
            opts.range === "past" || opts.range === "weekend"
              ? "all"
              : opts.range,
          freeOnly: opts.freeOnly,
          limit: opts.limit,
        })
      }
      const [allEvents, allHosts] = await Promise.all([
        deps.notion.listEvents(),
        deps.notion.listHosts().catch(() => [] as NotionHostSummary[]),
      ])
      const hostNameById = new Map(allHosts.map((h) => [h.notionId, h.name]))
      const enriched = allEvents.map((e) => ({
        ...e,
        hosts: e.hostIds
          .map((id) => hostNameById.get(id))
          .filter((n): n is string => Boolean(n)),
      }))
      return filterNotionEvents(enriched, opts)
    }

    const queryHosts = async (
      query?: string,
      typeFilter?: string,
      limit = 15
    ) => {
      if (deps.postgres && !deps.notion) {
        return (await deps.postgres.listHosts(query, limit)).map((h) => ({
          ...h,
          upcomingEventCount: undefined as number | undefined,
          pastEventCount: undefined as number | undefined,
        }))
      }
      const [allHosts, allEvents] = await Promise.all([
        deps.notion!.listHosts(),
        deps.notion!.listEvents().catch(() => [] as NotionEventSummary[]),
      ])
      const dayStart = startOfTorontoDay(new Date())
      const counts = new Map<string, { upcoming: number; past: number }>()
      for (const ev of allEvents) {
        const start = parseEventStart(ev.startsAt)
        const isPast = Boolean(start && start < dayStart)
        for (const hid of ev.hostIds) {
          const entry = counts.get(hid) ?? { upcoming: 0, past: 0 }
          if (isPast) entry.past += 1
          else entry.upcoming += 1
          counts.set(hid, entry)
        }
      }
      const q = query?.trim().toLowerCase()
      const t = typeFilter?.trim().toLowerCase()
      return allHosts
        .filter((h) => {
          if (q && !`${h.name} ${h.description}`.toLowerCase().includes(q))
            return false
          if (t && (h.type ?? "").toLowerCase() !== t) return false
          return true
        })
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, Math.max(1, Math.min(40, limit)))
        .map((h) => ({
          ...h,
          upcomingEventCount: counts.get(h.notionId)?.upcoming ?? 0,
          pastEventCount: counts.get(h.notionId)?.past ?? 0,
        }))
    }

    tools.push(
      {
        name: "search_events",
        description:
          "Search Toronto events on lesslonely.to — supports upcoming (today, weekend, week, upcoming), past/not-upcoming events, free-only, category, host name, or in-person/virtual.",
        scope: "public",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                "Optional search term (event name, venue, topic, host).",
            },
            category: {
              type: "string",
              description:
                "Optional category name (e.g. Books & Writing, Walks & Outdoors).",
            },
            host: {
              type: "string",
              description: "Optional host name substring.",
            },
            eventType: {
              type: "string",
              enum: ["In-Person", "Virtual"],
              description: "Filter by In-Person or Virtual.",
            },
            range: {
              type: "string",
              enum: ["today", "weekend", "week", "upcoming", "past", "all"],
              description:
                "Date range filter (default 'upcoming'). Use 'past' for already-occurred events.",
            },
            freeOnly: {
              type: "boolean",
              description: "Only return free ($0) events.",
            },
            limit: {
              type: "number",
              description: "Max events to return (1-25).",
            },
          },
        },
        execute: async (args: ExtendedEventFilter) => {
          const events = await queryEvents(args)
          return events.map((ev) => ({
            name: ev.name,
            whenToronto: formatTorontoTime(ev.startsAt),
            type: ev.type,
            place: ev.placeName,
            hasMapCoordinates:
              "placeLat" in ev &&
              typeof ev.placeLat === "number" &&
              "placeLon" in ev &&
              typeof ev.placeLon === "number",
            price:
              (ev.priceMin ?? 0) === 0 && (ev.priceMax ?? 0) === 0
                ? "Free"
                : `$${ev.priceMin ?? 0}${ev.priceMax && ev.priceMax !== ev.priceMin ? `–$${ev.priceMax}` : ""} CAD`,
            categories: ev.categories,
            hosts: ev.hosts,
            url: ev.url ?? "https://lesslonely.to",
          }))
        },
      },
      {
        name: "list_hosts",
        description:
          "List community event hosts on lesslonely.to with their links and upcoming/past event counts.",
        scope: "public",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Optional host name or bio search.",
            },
            type: {
              type: "string",
              enum: ["Organization", "Person"],
              description: "Optional host type filter.",
            },
            limit: {
              type: "number",
              description: "Max hosts to return (default 15, max 40).",
            },
          },
        },
        execute: async (args: {
          query?: string
          type?: string
          limit?: number
        }) => {
          const hosts = await queryHosts(
            args.query,
            args.type,
            args.limit ?? 15
          )
          return hosts.map((h) => ({
            name: h.name,
            type: h.type,
            description: h.description.slice(0, 200),
            upcomingEventCount: h.upcomingEventCount,
            pastEventCount: h.pastEventCount,
            instagramUrl: h.instagramUrl,
            lumaCalendarUrl: h.lumaCalendarUrl,
            websiteUrl: h.websiteUrl,
          }))
        },
      }
    )

    if (deps.notion) {
      tools.push(
        {
          name: "send_event_location",
          description:
            "Drop a native tappable WhatsApp map pin in the current chat for an upcoming lesslonely.to event (looks up coordinates from Notion by eventName, or uses explicit latitude/longitude).",
          scope: "public",
          parameters: {
            type: "object",
            properties: {
              eventName: {
                type: "string",
                description:
                  "Event name or venue substring to look up in Notion Events.",
              },
              title: {
                type: "string",
                description: "Optional pin label override.",
              },
              latitude: {
                type: "number",
                description:
                  "Optional explicit latitude (if not looking up an event).",
              },
              longitude: {
                type: "number",
                description:
                  "Optional explicit longitude (if not looking up an event).",
              },
            },
          },
          execute: async (
            args: {
              eventName?: string
              title?: string
              latitude?: number
              longitude?: number
            },
            ctx
          ) => {
            if (!ctx.surface.sendLocation) {
              return {
                sent: false,
                reason:
                  "Native map pins are not supported on this chat surface.",
              }
            }
            let lat = args.latitude
            let lon = args.longitude
            let title = args.title?.trim()
            let matchedEventName: string | undefined

            if (
              (typeof lat !== "number" || typeof lon !== "number") &&
              args.eventName?.trim()
            ) {
              const allEvents = await deps.notion!.listEvents()
              const q = args.eventName.trim().toLowerCase()
              const dayStart = startOfTorontoDay(new Date())
              const candidates = allEvents
                .filter((e) =>
                  `${e.name} ${e.placeName ?? ""}`.toLowerCase().includes(q)
                )
                .sort((a, b) => {
                  const aUp =
                    !a.startsAt ||
                    (parseEventStart(a.startsAt)?.getTime() ?? 0) >=
                      dayStart.getTime()
                      ? 0
                      : 1
                  const bUp =
                    !b.startsAt ||
                    (parseEventStart(b.startsAt)?.getTime() ?? 0) >=
                      dayStart.getTime()
                      ? 0
                      : 1
                  if (aUp !== bUp) return aUp - bUp
                  return (a.startsAt ?? "9999").localeCompare(
                    b.startsAt ?? "9999"
                  )
                })
              const withCoords = candidates.find(
                (e) =>
                  typeof e.placeLat === "number" &&
                  typeof e.placeLon === "number"
              )
              if (!withCoords) {
                const first = candidates[0]
                return {
                  sent: false,
                  reason: first
                    ? `Found "${first.name}", but it does not have map coordinates saved in Notion yet.`
                    : `No event matched "${args.eventName}".`,
                }
              }
              lat = withCoords.placeLat!
              lon = withCoords.placeLon!
              matchedEventName = withCoords.name
              title = title || withCoords.placeName || withCoords.name
            }

            if (typeof lat !== "number" || typeof lon !== "number") {
              return {
                sent: false,
                reason:
                  "Provide either eventName or both latitude and longitude.",
              }
            }

            const sent = await ctx.surface.sendLocation({
              channelId: ctx.channel.channelId,
              latitude: lat,
              longitude: lon,
              title: title || "Event location",
            })
            return {
              sent: true,
              messageId: sent.messageId,
              eventName: matchedEventName ?? null,
              title: title || "Event location",
              latitude: lat,
              longitude: lon,
            }
          },
        },
        {
          name: "post_whatsapp_event",
          description:
            "Post a native WhatsApp RSVP calendar event card in the current chat from a Notion event (by eventName) or custom details.",
          scope: "ops",
          requiredRoles: ["admin", "organizer"],
          mutating: true,
          parameters: {
            type: "object",
            properties: {
              eventName: {
                type: "string",
                description:
                  "Optional Notion event name to pull time, description, and location from.",
              },
              name: {
                type: "string",
                description:
                  "Custom event title (overrides Notion event name).",
              },
              description: {
                type: "string",
                description: "Optional short description.",
              },
              startTimeIso: {
                type: "string",
                description:
                  "Optional ISO start timestamp (e.g. 2026-12-20T14:00:00-05:00).",
              },
              endTimeIso: {
                type: "string",
                description: "Optional ISO end timestamp.",
              },
              locationName: {
                type: "string",
                description: "Optional venue name.",
              },
            },
          },
          execute: async (
            args: {
              eventName?: string
              name?: string
              description?: string
              startTimeIso?: string
              endTimeIso?: string
              locationName?: string
            },
            ctx
          ) => {
            if (!ctx.surface.sendCalendarEvent) {
              return {
                sent: false,
                reason:
                  "Native WhatsApp events are not supported on this chat surface.",
              }
            }
            let name = args.name?.trim()
            let description = args.description?.trim()
            let startMs = args.startTimeIso
              ? Date.parse(args.startTimeIso)
              : Number.NaN
            const endMs = args.endTimeIso
              ? Date.parse(args.endTimeIso)
              : Number.NaN
            let locationName = args.locationName?.trim()

            if (args.eventName?.trim()) {
              const allEvents = await deps.notion!.listEvents()
              const q = args.eventName.trim().toLowerCase()
              const match = allEvents.find((e) =>
                e.name.toLowerCase().includes(q)
              )
              if (!match) {
                return {
                  sent: false,
                  reason: `No event matched "${args.eventName}".`,
                }
              }
              name = name || match.name
              description =
                description ||
                [match.description.slice(0, 220), match.url]
                  .filter(Boolean)
                  .join("\n\n")
              if (Number.isNaN(startMs) && match.startsAt) {
                const parsed = parseEventStart(match.startsAt)
                if (parsed) startMs = parsed.getTime()
              }
              locationName = locationName || match.placeName || undefined
            }

            if (!name || Number.isNaN(startMs)) {
              return {
                sent: false,
                reason: "Event needs a title and valid start time.",
              }
            }
            const startTimeSec = Math.floor(startMs / 1000)
            const endTimeSec = Number.isNaN(endMs)
              ? undefined
              : Math.floor(endMs / 1000)
            const sent = await ctx.surface.sendCalendarEvent({
              channelId: ctx.channel.channelId,
              name,
              description,
              startTimeSec,
              endTimeSec,
              locationName,
            })
            return { sent: true, messageId: sent.messageId, name, startTimeSec }
          },
        },
        {
          name: "pin_chat_message",
          description:
            "Pin a WhatsApp message in the current chat (e.g. a weekend digest or organizer announcement).",
          scope: "ops",
          requiredRoles: ["admin", "organizer"],
          mutating: true,
          parameters: {
            type: "object",
            properties: {
              messageId: {
                type: "string",
                description:
                  "WhatsApp message ID to pin (or reply to a message and omit).",
              },
              durationDays: {
                type: "number",
                enum: [1, 7, 30],
                description: "How long to pin: 1, 7 (default), or 30 days.",
              },
            },
          },
          execute: async (
            args: { messageId?: string; durationDays?: number },
            ctx
          ) => {
            if (!ctx.surface.pinMessage) {
              return {
                pinned: false,
                reason:
                  "Pinning messages is not supported on this chat surface.",
              }
            }
            const targetId = args.messageId?.trim() || ctx.event.targetMessageId
            if (!targetId) {
              return {
                pinned: false,
                reason:
                  "Swipe-reply to the message you want pinned, or pass its messageId.",
              }
            }
            const days =
              args.durationDays === 1 || args.durationDays === 30
                ? args.durationDays
                : 7
            await ctx.surface.pinMessage({
              channelId: ctx.channel.channelId,
              messageId: targetId,
              durationSeconds: days * 24 * 3600,
            })
            return { pinned: true, messageId: targetId, durationDays: days }
          },
        },
        {
          name: "list_event_series",
          description:
            "List recurring Event Series on lesslonely.to with their hosts and event counts.",
          scope: "public",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "Optional series name search.",
              },
            },
          },
          execute: async (args: { query?: string }) => {
            const [series, hosts, events] = await Promise.all([
              deps.notion!.listSeries(),
              deps.notion!.listHosts().catch(() => [] as NotionHostSummary[]),
              deps.notion!.listEvents().catch(() => [] as NotionEventSummary[]),
            ])
            const hostNameById = new Map(hosts.map((h) => [h.notionId, h.name]))
            const dayStart = startOfTorontoDay(new Date())
            const upcomingIds = new Set(
              events
                .filter((e) => {
                  const s = parseEventStart(e.startsAt)
                  return !s || s >= dayStart
                })
                .map((e) => e.notionId)
            )
            const q = args.query?.trim().toLowerCase()
            return series
              .filter(
                (s) =>
                  !q || `${s.name} ${s.description}`.toLowerCase().includes(q)
              )
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((s) => ({
                name: s.name,
                description: s.description.slice(0, 200),
                hosts: s.hostIds
                  .map((id) => hostNameById.get(id))
                  .filter((n): n is string => Boolean(n)),
                totalEvents: s.eventIds.length,
                upcomingEvents: s.eventIds.filter((id) => upcomingIds.has(id))
                  .length,
              }))
          },
        }
      )
    }
  }

  const vcReadClient = deps.vibeCheckNotion ?? deps.notion
  if (deps.enableVibeCheckReadTools && vcReadClient) {
    tools.push(
      {
        name: "vibe_check_summary",
        description:
          "Get an aggregate summary of the Notion 'Get Involved Form Submissions' vibe-check queue (counts by status and involvement type).",
        scope: "ops",
        requiredRoles: ["admin", "organizer", "vibe_checker"],
        parameters: { type: "object", properties: {} },
        execute: async () => {
          const subs = await vcReadClient.listGetInvolvedSubmissions()
          const byStatus: Record<string, number> = {}
          const byInvolvementType: Record<string, number> = {}
          const pendingByType: Record<string, number> = {}
          for (const s of subs) {
            const st = s.status ?? "Unset"
            byStatus[st] = (byStatus[st] ?? 0) + 1
            for (const t of s.involvementTypes) {
              byInvolvementType[t] = (byInvolvementType[t] ?? 0) + 1
              if (st.toLowerCase() === "pending") {
                pendingByType[t] = (pendingByType[t] ?? 0) + 1
              }
            }
          }
          return {
            total: subs.length,
            byStatus,
            byInvolvementType,
            pendingByType,
          }
        },
      },
      {
        name: "list_vibe_checks",
        description:
          "List entries from Notion 'Get Involved Form Submissions' filtered by status (Pending, Vibe Passed, Vibe Failed), involvement type, or person/gathering name. Personal email/phone are omitted by default unless includeContact=true AND a specific query is given.",
        scope: "ops",
        requiredRoles: ["admin", "organizer", "vibe_checker"],
        parameters: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["Pending", "Vibe Passed", "Vibe Failed"],
              description: "Filter by vibe-check status.",
            },
            involvementType: {
              type: "string",
              description:
                "Substring filter (e.g. 'organizer', 'existing', 'supporter').",
            },
            query: {
              type: "string",
              description: "Search by respondent or gathering name.",
            },
            includeContact: {
              type: "boolean",
              description:
                "Include email/phone ONLY when looking up a specific person (requires query).",
            },
            limit: {
              type: "number",
              description: "Max submissions to return (default 15, max 40).",
            },
          },
        },
        execute: async (args: {
          status?: string
          involvementType?: string
          query?: string
          includeContact?: boolean
          limit?: number
        }) => {
          const subs = await vcReadClient.listGetInvolvedSubmissions()
          const stQ = args.status?.trim().toLowerCase()
          const typeQ = args.involvementType?.trim().toLowerCase()
          const q = args.query?.trim().toLowerCase()
          const filtered = subs
            .filter((s: GetInvolvedSubmission) => {
              if (stQ && (s.status ?? "").toLowerCase() !== stQ) return false
              if (
                typeQ &&
                !s.involvementTypes.some((t) => t.toLowerCase().includes(typeQ))
              )
                return false
              if (
                q &&
                !`${s.respondentName} ${s.gatheringName}`
                  .toLowerCase()
                  .includes(q)
              )
                return false
              return true
            })
            .sort((a, b) =>
              (b.lastEditedTime ?? "").localeCompare(a.lastEditedTime ?? "")
            )
            .slice(0, Math.max(1, Math.min(40, args.limit ?? 15)))
          // Never bulk-dump personal contact info: require a specific query (>= 3 chars) matching <= 3 people
          const allowContact =
            args.includeContact === true &&
            Boolean(q && q.length >= 3) &&
            filtered.length <= 3

          // Lets Courage say who already handled someone when asked by name.
          const decisions = new Map<string, string>()
          if (deps.signUpDone && filtered.length <= 3) {
            for (const s of filtered) {
              const done = await deps.signUpDone(s.notionId)
              if (done) decisions.set(s.notionId, done)
            }
          }

          return {
            totalMatched: filtered.length,
            submissions: filtered.map((s) => ({
              pageId: s.notionId,
              respondentName: s.respondentName || "(Untitled)",
              status: s.status ?? "Unset",
              alreadyDecided: decisions.get(s.notionId),
              involvementTypes: s.involvementTypes,
              gatheringName: s.gatheringName || null,
              gatheringUrl: s.url,
              notionUrl: s.notionUrl,
              hasEmail: Boolean(s.contactEmail),
              hasPhone: Boolean(s.contactPhone),
              ...(allowContact
                ? {
                    contactEmail: s.contactEmail,
                    contactPhone: s.contactPhone,
                    contactNote: s.contact || null,
                  }
                : {}),
            })),
          }
        },
      },
      {
        name: "audit_events",
        description:
          "Audit Notion Events for organizer ops: total upcoming vs past counts, and upcoming events missing map locations (Where), cover images, URLs, or hosts.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: { type: "object", properties: {} },
        execute: async () => {
          if (!deps.notion)
            throw new Error("Calendar Notion client is not configured.")
          const allEvents = await deps.notion.listEvents()
          const dayStart = startOfTorontoDay(new Date())
          const upcoming: NotionEventSummary[] = []
          let pastCount = 0
          let undatedCount = 0
          for (const ev of allEvents) {
            const start = parseEventStart(ev.startsAt)
            if (!start) {
              undatedCount += 1
            } else if (start < dayStart) {
              pastCount += 1
            } else {
              upcoming.push(ev)
            }
          }
          upcoming.sort((a, b) =>
            (a.startsAt ?? "9999").localeCompare(b.startsAt ?? "9999")
          )
          const missingWhere = upcoming.filter((e) => !e.hasPlace)
          const missingCover = upcoming.filter((e) => !e.hasCoverImage)
          const missingUrl = upcoming.filter((e) => !e.url)
          const missingHost = upcoming.filter((e) => e.hostIds.length === 0)
          return {
            totals: {
              total: allEvents.length,
              upcoming: upcoming.length,
              past: pastCount,
              undated: undatedCount,
            },
            upcomingIssues: {
              missingMapPinCount: missingWhere.length,
              missingCoverImageCount: missingCover.length,
              missingUrlCount: missingUrl.length,
              missingHostCount: missingHost.length,
              upcomingMissingMapPin: missingWhere.slice(0, 15).map((e) => ({
                name: e.name,
                whenToronto: formatTorontoTime(e.startsAt),
                type: e.type,
              })),
            },
          }
        },
      },
      {
        name: "preview_organizer_brief",
        description:
          "Generate the live Morning Organizer Brief on demand (pending approvals, pending vibe checks, next 7 days of events, and calendar health).",
        scope: "ops",
        requiredRoles: ["admin", "organizer", "vibe_checker"],
        parameters: { type: "object", properties: {} },
        execute: async (_args, ctx) => ({
          brief: await buildMorningOrganizerBrief({
            engine: deps.engine,
            opsChannelId: ctx.channel.channelId,
            postgres: deps.postgres,
            notion: deps.notion,
            vibeCheckNotion: deps.vibeCheckNotion,
            signUpsSection: deps.signUpsSection,
          }),
        }),
      },
      {
        name: "preview_weekend_digest",
        description:
          "Preview the public 'This Weekend in Toronto' events digest in WhatsApp formatting before posting it.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: { type: "object", properties: {} },
        execute: async () => ({
          digest:
            (await buildWeekendEventsDigest({
              postgres: deps.postgres,
              notion: deps.notion,
            })) ?? "No upcoming events found for this weekend.",
        }),
      }
    )
  }

  const signUpRelease = deps.signUpRelease
  if (signUpRelease) {
    tools.push({
      name: "hand_back_sign_up",
      description:
        "Take the ⏳ off a sign-up when the person who opened it won't decide it (e.g. 'let someone else decide', 'I'm busy', 'not my area'). Changes nothing in Notion. Always call this in that case instead of only saying so.",
      scope: "ops",
      requiredRoles: ["admin", "organizer", "vibe_checker"],
      parameters: {
        type: "object",
        properties: {
          notionPageId: {
            type: "string",
            description:
              "The sign-up's page ID, from the swipe-reply context or list_vibe_checks.",
          },
        },
        required: ["notionPageId"],
      },
      execute: async (args: { notionPageId: string }) => ({
        message: await signUpRelease(args.notionPageId),
      }),
    })
  }

  if (deps.enableVibeCheckTools) {
    tools.push({
      name: "propose_vibe_check_approval",
      description:
        "Post a vibe-check decision card in #ops so an authorized organizer/vibe-checker can react 👍 to mark Vibe Passed (or Vibe Failed if targetStatus='Vibe Failed') or 👎 to dismiss.",
      scope: "ops",
      requiredRoles: ["admin", "organizer", "vibe_checker"],
      mutating: true,
      parameters: {
        type: "object",
        properties: {
          applicantName: { type: "string" },
          applicantEmail: { type: "string" },
          notionPageId: {
            type: "string",
            description: "Notion page ID from list_vibe_checks.",
          },
          targetStatus: {
            type: "string",
            enum: ["Vibe Passed", "Vibe Failed"],
            description: "Target Notion status (default 'Vibe Passed').",
          },
          notes: { type: "string" },
        },
        required: ["applicantName"],
      },
      execute: async (args: VibeCheckApprovalPayload, ctx) => {
        const done =
          args.notionPageId && (await deps.signUpDone?.(args.notionPageId))
        if (done) return { status: "already_decided", message: done }
        const targetStatus =
          args.targetStatus ?? deps.approvalStatusValue ?? "Vibe Passed"
        const proposal =
          await deps.engine.proposals.create<VibeCheckApprovalPayload>({
            kind: "vibe_check_approval",
            channelId: ctx.channel.channelId,
            summary: `${targetStatus}: ${args.applicantName}`,
            payload: {
              ...args,
              targetStatus: args.targetStatus ?? "Vibe Passed",
            },
            requiredRoles: ["admin", "organizer", "vibe_checker"],
            requesterId: ctx.person.id,
          })
        const hasPoll = Boolean(ctx.surface.sendPoll)
        const cardText = [
          `👋 *Vibe check:* ${args.applicantName} → *${targetStatus}*`,
          args.notes ? args.notes : null,
          hasPoll
            ? null
            : `Tap 👍 to mark them *${targetStatus}* (or 👎 to dismiss).`,
        ]
          .filter(Boolean)
          .join("\n\n")
        const sent = await ctx.surface.sendMessage({
          channelId: ctx.channel.channelId,
          text: cardText,
        })
        if (args.notionPageId) {
          await deps.engine.interactive.bindMessageContext({
            channelId: ctx.channel.channelId,
            messageId: sent.messageId,
            kind: "vibe_check",
            entityId: args.notionPageId,
            label: args.applicantName,
            metadata: { proposalId: proposal.id },
          })
        }
        let pollPosted = false
        if (hasPoll) {
          const posted = await deps.engine.interactive
            .postActionPoll(ctx.surface, {
              channelId: ctx.channel.channelId,
              kind: "lesslonely:vibe_check_menu",
              question: `${args.applicantName} · vibe check (60s undo)`,
              options: [...VIBE_CHECK_POLL_OPTIONS],
              payload: {
                pageId: args.notionPageId,
                applicantName: args.applicantName,
                proposalId: proposal.id,
              },
              requiredRoles: ["admin", "organizer", "vibe_checker"],
              singleUse: true,
              policy: {
                mode: "grace_timer",
                graceSeconds: 60,
                quorum: 1,
                vetoAction: "dismiss",
              },
            })
            .catch(() => null)
          pollPosted = Boolean(posted)
        }
        if (!pollPosted) {
          await deps.engine.proposals.attachSurfaceMessage(
            proposal.id,
            sent.messageId
          )
        }
        return {
          proposalId: proposal.id,
          messageId: sent.messageId,
          status: "proposed",
        }
      },
    })
  }

  if (deps.enableSchemaCheckTool && deps.notion) {
    tools.push({
      name: "check_notion_schema",
      description:
        "Verify all 3 lesslonely.to Notion calendar data sources (Events, Event Series, Hosts) against the contract.",
      scope: "ops",
      requiredRoles: ["admin", "organizer"],
      parameters: { type: "object", properties: {} },
      execute: async () => deps.notion!.checkSchemas(),
    })
  }

  if (deps.kanban) {
    const writeMode: KanbanWriteMode = deps.kanbanWriteMode ?? "read_only"
    tools.push(
      {
        name: "inspect_feature_board",
        description:
          "Inspect the lesslonely.to Notion Feature Requests Kanban schema (columns, status options, and property IDs).",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        parameters: { type: "object", properties: {} },
        execute: async () => deps.kanban!.inspectBoard(true),
      },
      {
        name: "list_feature_requests",
        description:
          "List feature request cards on the lesslonely.to Notion Kanban board, optionally filtered by status or keyword.",
        scope: "ops",
        requiredRoles: ["admin", "organizer", "vibe_checker"],
        parameters: {
          type: "object",
          properties: {
            status: {
              type: "string",
              description: "Filter by exact Kanban column/status name.",
            },
            query: { type: "string", description: "Keyword filter." },
            limit: {
              type: "number",
              description: "Max cards to return (1-50).",
            },
          },
        },
        execute: async (args: {
          status?: string
          query?: string
          limit?: number
        }) => deps.kanban!.listCards(args),
      }
    )
    if (writeMode === "create_only" || writeMode === "full") {
      tools.push({
        name: "log_feature_request",
        description:
          "Create a new feature request card on the lesslonely.to Notion Kanban board from WhatsApp.",
        scope: "ops",
        requiredRoles: ["admin", "organizer", "vibe_checker"],
        mutating: true,
        parameters: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description: "Short clear title of the feature request.",
            },
            description: {
              type: "string",
              description:
                "Details, acceptance criteria, or context from the chat.",
            },
            status: {
              type: "string",
              description:
                "Optional initial Kanban column name (must match an existing option).",
            },
          },
          required: ["title"],
        },
        execute: async (
          args: { title: string; description?: string; status?: string },
          ctx
        ) => {
          const card = await deps.kanban!.createCard({
            title: args.title,
            description: args.description,
            requestedBy: ctx.person.displayName,
            status: args.status,
          })
          return { created: true, card }
        },
      })
    }
    if (writeMode === "full") {
      tools.push({
        name: "update_feature_request_status",
        description:
          "Move an existing feature request card on the Kanban board to a valid status column.",
        scope: "ops",
        requiredRoles: ["admin", "organizer"],
        mutating: true,
        parameters: {
          type: "object",
          properties: {
            pageId: { type: "string" },
            status: { type: "string" },
            prUrl: { type: "string" },
            previewUrl: { type: "string" },
            notes: { type: "string" },
          },
          required: ["pageId"],
        },
        execute: async (args: {
          pageId: string
          status?: string
          prUrl?: string
          previewUrl?: string
          notes?: string
        }) => {
          const result = await deps.kanban!.updateCard(args)
          return {
            updated: true,
            pageId: args.pageId,
            updatedFields: result.updatedFields,
          }
        },
      })
    }
  }

  if (deps.listPrJobs) {
    tools.push({
      name: "list_pr_jobs",
      description:
        "List recent asynchronous Stage 2 PR worker jobs (status, branch, verification result, self-heal count, PR URL).",
      scope: "ops",
      requiredRoles: ["admin", "organizer"],
      parameters: { type: "object", properties: {} },
      execute: async () => deps.listPrJobs!(),
    })
  }
  if (deps.inspectPrJob) {
    tools.push({
      name: "inspect_pr_job",
      description:
        "Inspect a specific PR worker job by ID to diagnose failures, view setup/verify/self-heal attempts, and read redacted verification output.",
      scope: "ops",
      requiredRoles: ["admin", "organizer"],
      parameters: {
        type: "object",
        properties: {
          jobId: {
            type: "string",
            description: "PR worker job ID (e.g. job_2d1ce824-7).",
          },
        },
        required: ["jobId"],
      },
      execute: async (args: { jobId: string }) => {
        const found = await deps.inspectPrJob!(args.jobId)
        return found ?? { error: `Job '${args.jobId}' not found.` }
      },
    })
  }
  if (deps.retryPrJob) {
    tools.push({
      name: "retry_pr_job",
      description:
        "Re-enqueue a failed or previous Stage 2 PR worker job with optional guidance so Courage can diagnose and retry it.",
      scope: "ops",
      requiredRoles: ["admin", "organizer"],
      mutating: true,
      parameters: {
        type: "object",
        properties: {
          jobId: { type: "string", description: "Previous job ID to retry." },
          guidance: {
            type: "string",
            description:
              "Optional extra instructions or diagnosis for the retry.",
          },
        },
        required: ["jobId"],
      },
      execute: async (args: { jobId: string; guidance?: string }, ctx) =>
        deps.retryPrJob!(args.jobId, ctx.person.displayName, args.guidance),
    })
  }

  return {
    name: "lesslonely",
    description:
      "Capability-gated Notion Kanban, events, and ops workflows for lesslonely.to.",
    tools,
  }
}
