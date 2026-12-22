import type {
  ChannelMode,
  ChannelPolicy,
  EngineTool,
  PersonRecord,
  Role,
} from "./types.ts"

export const VALID_CHANNEL_MODES: ReadonlySet<ChannelMode> = new Set([
  "ops",
  "proactive",
  "mention_only",
  "announcements",
  "silent",
])

export function validateChannelPolicy(policy: ChannelPolicy): ChannelPolicy {
  if (!policy.channelId || typeof policy.channelId !== "string") {
    throw new Error("ChannelPolicy requires a non-empty channelId.")
  }
  if (!VALID_CHANNEL_MODES.has(policy.mode)) {
    throw new Error(
      `Invalid channel mode '${String(policy.mode)}' for channel '${policy.channelId}'. Valid modes: ${[...VALID_CHANNEL_MODES].join(", ")}.`
    )
  }
  if (
    policy.mode === "ops" &&
    (!policy.allowedRoles || policy.allowedRoles.length === 0)
  ) {
    throw new Error(
      `Ops channel '${policy.channelId}' must declare a non-empty allowedRoles list.`
    )
  }
  if (policy.mode !== "ops" && policy.allowOpsMemory) {
    throw new Error(
      `Channel '${policy.channelId}' cannot set allowOpsMemory=true unless mode is 'ops'.`
    )
  }
  return policy
}

export function hasAnyRole(
  person: PersonRecord,
  required: readonly Role[] | undefined,
  options: { readonly failClosedOnEmpty?: boolean } = {}
): boolean {
  if (!required || required.length === 0) {
    return !options.failClosedOnEmpty
  }
  return required.some((role) => person.roles.includes(role))
}

export function canUseTool(
  tool: EngineTool<any>,
  person: PersonRecord,
  channel: ChannelPolicy
): boolean {
  if (tool.scope === "ops") {
    if (channel.mode !== "ops") return false
    if (!hasAnyRole(person, channel.allowedRoles, { failClosedOnEmpty: true }))
      return false
    if (!hasAnyRole(person, tool.requiredRoles, { failClosedOnEmpty: false }))
      return false
    return true
  }
  return hasAnyRole(person, tool.requiredRoles, { failClosedOnEmpty: false })
}

export function filterToolsForTurn(
  tools: readonly EngineTool<any>[],
  person: PersonRecord,
  channel: ChannelPolicy
): EngineTool<any>[] {
  return tools.filter((tool) => canUseTool(tool, person, channel))
}

/**
 * Hard privacy invariant:
 * `ops_private` memories are ONLY readable in `ops` channels that explicitly enable `allowOpsMemory === true`
 * AND when the requester holds one of that channel's `allowedRoles`.
 */
export function canReadOpsMemory(
  person: PersonRecord,
  channel: ChannelPolicy
): boolean {
  if (channel.mode !== "ops") return false
  if (channel.allowOpsMemory !== true) return false
  return hasAnyRole(person, channel.allowedRoles, { failClosedOnEmpty: true })
}
