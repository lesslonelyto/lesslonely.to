import type { ChannelPolicy, ModelTier } from "./types.ts"

export type TierDecision = {
  readonly tier: ModelTier
  readonly reason: string
}

const QUICK_LOOKUP_PATTERNS: readonly RegExp[] = [
  /^(?:when|where|what\s+time|what(?:'s|\s+is)\s+(?:happening|on|next|the\s+link))\b/i,
  /\b(?:next\s+event|this\s+week(?:end)?|tonight|tomorrow|free\s+events|list\s+hosts|who\s+hosts)\b/i,
]

const DEEP_WORK_PATTERNS: readonly RegExp[] = [
  /\b(?:approve|reject|vibe\s*check|publish|announce|sync|migrate|refactor|plan|strategy|compare|audit|debug)\b/i,
]

/**
 * Deterministic fast-path tier router modelled on Courage's decision layer:
 * hard signals can only upgrade (never downgrade), and ambiguous requests default safely to `standard`.
 */
export function chooseModelTier(input: {
  readonly text: string
  readonly channel: ChannelPolicy
  readonly hasMutatingTools: boolean
}): TierDecision {
  const trimmed = input.text.trim()

  if (DEEP_WORK_PATTERNS.some((p) => p.test(trimmed))) {
    return {
      tier: input.channel.mode === "ops" ? "deep" : "standard",
      reason: "complex_or_workflow_signal",
    }
  }
  if (
    trimmed.length <= 140 &&
    !input.hasMutatingTools &&
    QUICK_LOOKUP_PATTERNS.some((p) => p.test(trimmed))
  ) {
    return { tier: "quick", reason: "short_read_only_lookup" }
  }
  if (trimmed.length > 500) {
    return { tier: "deep", reason: "long_multi_part_request" }
  }
  return { tier: "standard", reason: "default_safe_tier" }
}
