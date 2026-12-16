export type HighlightSegment = {
  text: string
  match: boolean
}

function stripDiacritics(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  const curr = new Array<number>(b.length + 1)

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      // Damerau transposition (e.g. "imporv" -> "improv", "readng" -> "reading")
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        curr[j] = Math.min(curr[j], prev[j - 2] + 1)
      }
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j]
    }
  }

  return prev[b.length]
}

function isFuzzyWordMatch(word: string, token: string): boolean {
  if (token.length < 3 || word.length < 3) return false
  if (word.includes(token)) return true
  const maxEdits = token.length >= 6 ? 2 : 1
  if (Math.abs(word.length - token.length) > maxEdits) {
    // Also allow fuzzy prefix matching on longer words (e.g. "readng" vs "reading")
    if (word.length > token.length) {
      const prefix = word.slice(0, token.length + 1)
      return editDistance(prefix, token) <= maxEdits
    }
    return false
  }
  return editDistance(word, token) <= maxEdits
}

/**
 * Splits `text` into highlighted and plain segments for a search query.
 * Supports accent-insensitive substring matching ("cafe" -> "Café") and
 * fuzzy typo word matching ("readng" -> "Reading", "imporv" -> "Improv").
 */
export function buildHighlightSegments(
  text: string,
  query: string
): HighlightSegment[] {
  if (!text) return []
  const tokens = stripDiacritics(query)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2)
    .slice(0, 6)

  if (tokens.length === 0) {
    return [{ text, match: false }]
  }

  // Split preserving separators so original punctuation & diacritics stay intact.
  const parts = text.split(/([A-Za-z0-9\u00C0-\u024F]+)/)
  const segments: HighlightSegment[] = []

  for (const part of parts) {
    if (!part) continue
    const normPart = stripDiacritics(part)
    if (!/^[a-z0-9]+$/.test(normPart)) {
      segments.push({ text: part, match: false })
      continue
    }

    // 1. Check exact / prefix substring match within this word first.
    let substringStart = -1
    let substringLen = 0
    for (const token of tokens) {
      const idx = normPart.indexOf(token)
      if (idx !== -1 && token.length > substringLen) {
        substringStart = idx
        substringLen = token.length
      }
    }

    if (substringStart !== -1 && part.length === normPart.length) {
      if (substringStart > 0) {
        segments.push({
          text: part.slice(0, substringStart),
          match: false,
        })
      }
      segments.push({
        text: part.slice(substringStart, substringStart + substringLen),
        match: true,
      })
      if (substringStart + substringLen < part.length) {
        segments.push({
          text: part.slice(substringStart + substringLen),
          match: false,
        })
      }
      continue
    }

    // 2. Otherwise check fuzzy typo match (or accented full-word substring match).
    const matched =
      substringStart !== -1 ||
      tokens.some((token) => isFuzzyWordMatch(normPart, token))
    segments.push({ text: part, match: matched })
  }

  // Merge adjacent segments with the same match flag for clean DOM output.
  const merged: HighlightSegment[] = []
  for (const seg of segments) {
    const prev = merged[merged.length - 1]
    if (prev && prev.match === seg.match) {
      prev.text += seg.text
    } else {
      merged.push({ ...seg })
    }
  }
  return merged
}
