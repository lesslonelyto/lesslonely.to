import { Badge } from "@/components/ui/badge"
import { formatPriceLabel } from "@/lib/event-price"
import type { ComponentProps } from "react"

type EventPriceBadgeProps = Omit<
  ComponentProps<typeof Badge>,
  "children" | "variant"
> & {
  minPrice?: number | null
  maxPrice?: number | null
}

export function EventPriceBadge({
  minPrice,
  maxPrice,
  ...otherProps
}: EventPriceBadgeProps) {
  return (
    <Badge {...otherProps} variant="ghost">
      {formatPriceLabel(minPrice, maxPrice)}
    </Badge>
  )
}
