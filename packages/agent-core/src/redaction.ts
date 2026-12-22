const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/g, // OpenAI / Anthropic / Stripe-like secret keys
  /\bntn_[A-Za-z0-9]{20,}\b/g, // Notion integration tokens
  /\bsecret_[A-Za-z0-9]{20,}\b/g, // Legacy Notion secret tokens
  /\bre_[A-Za-z0-9_]{20,}\b/g, // Resend API keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // Classic GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, // Fine-grained GitHub PATs
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google / Gemini API keys
  /\bnapi_[A-Za-z0-9_-]{20,}\b/g, // Neon API keys
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access keys
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWTs
  /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/gi, // Postgres URLs with password
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
]

export function containsCredential(text: string): boolean {
  for (const pattern of CREDENTIAL_PATTERNS) {
    pattern.lastIndex = 0
    if (pattern.test(text)) return true
  }
  return false
}

export function redactSecrets(
  text: string,
  knownSecrets: readonly string[] = []
): string {
  let out = text
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join("[REDACTED]")
    }
  }
  for (const pattern of CREDENTIAL_PATTERNS) {
    pattern.lastIndex = 0
    out = out.replace(pattern, "[REDACTED]")
  }
  return out
}

/** Strips brackets, control characters, and newlines so user display names cannot spoof prompt framing. */
export function sanitizeDisplayName(raw: string | undefined): string {
  if (!raw) return "Member"
  const cleaned = raw
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .replace(/[\[\]|<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
  return cleaned || "Member"
}
