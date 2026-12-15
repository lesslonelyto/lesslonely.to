const currency = new Intl.NumberFormat("en-CA", {
  style: "currency",
  currency: "CAD",
  trailingZeroDisplay: "stripIfInteger",
})

/**
 * Builds the price badge label from the two independent Notion bounds.
 *
 * Only bounds that are actually present count. A single present bound renders
 * as that one value, never as a "$0 – $X" range, because a missing bound is
 * unknown pricing, not a real $0. Both bounds absent (or both zero) is Free.
 */
export function formatPriceLabel(
  minPrice?: number | null,
  maxPrice?: number | null
) {
  const bounds = [minPrice, maxPrice].filter(
    (value): value is number => value != null
  )
  const lower = bounds.length ? Math.min(...bounds) : 0
  const upper = bounds.length ? Math.max(...bounds) : 0
  if (lower === 0 && upper === 0) return "Free"
  if (lower === upper) return currency.format(upper)
  return `${currency.format(lower)} - ${currency.format(upper)}`
}
