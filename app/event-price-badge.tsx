import { Badge } from "@/components/ui/badge"
import type { ComponentProps } from "react"

type EventPriceBadgeProps = Omit<
  ComponentProps<typeof Badge>,
  "children" | "variant"
> & {
  minPrice?: number | null
  maxPrice?: number | null
}

const currency = new Intl.NumberFormat("en-CA", {
  style: "currency",
  currency: "CAD",
  trailingZeroDisplay: "stripIfInteger",
})

export function EventPriceBadge({
  minPrice,
  maxPrice,
  ...otherProps
}: EventPriceBadgeProps) {
  const lower = Math.min(minPrice ?? 0, maxPrice ?? 0)
  const upper = Math.max(minPrice ?? 0, maxPrice ?? 0)
  const label =
    lower === 0 && upper === 0
      ? "Free"
      : lower === upper
        ? currency.format(lower)
        : `${currency.format(lower)} - ${currency.format(upper)}`

  return (
    <Badge {...otherProps} variant="ghost">
      {label}
    </Badge>
  )
}
