import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Badge } from "@/components/ui/badge"
import type { Event, EventCategory } from "@lesslonely/db"
import { eventCoverProps } from "@/lib/event-cover"
import { withLumaSource } from "@/lib/luma-url"
import { first } from "lodash-es"
import type { ComponentProps, FC } from "react"

import { EventTime } from "./event-time"
import { EventPriceBadge } from "./event-price-badge"
import { cn } from "cn"

type PriceValue = number | { toNumber(): number } | null

type EventItemProps = Omit<
  ComponentProps<typeof Item>,
  "children" | "render"
> & {
  event: Pick<Event, "name" | "description" | "startsAt" | "coverImageUrls"> & {
    endsAt?: Date | null
    priceMin: PriceValue
    priceMax: PriceValue
    categories: Pick<EventCategory, "notionId" | "name" | "color">[]
  }
  url: string
}

function toPriceNumber(value: PriceValue): number | null {
  if (value === null) return null
  return typeof value === "number" ? value : value.toNumber()
}

export const EventItem: FC<EventItemProps> = ({
  event,
  url,
  className,
  ...otherProps
}) => {
  const coverImageUrl = first(event.coverImageUrls)
  const cover = coverImageUrl
    ? eventCoverProps(coverImageUrl, { width: 112, height: 112 })
    : undefined
  return (
    <Item
      variant="muted"
      className={cn("event-item items-start gap-y-2.5", className)}
      {...otherProps}
      render={
        <a href={withLumaSource(url)} target="_blank" rel="noopener">
          <ItemContent className="min-w-0">
            {event.startsAt && (
              <EventTime
                startsAt={event.startsAt}
                endsAt={event.endsAt}
                className="font-medium text-muted-foreground"
              />
            )}
            <ItemTitle className="font-heading text-lg leading-[1.2] font-medium">
              {event.name}
            </ItemTitle>
            {event.description && (
              <ItemDescription>{event.description}</ItemDescription>
            )}
          </ItemContent>
          {cover?.src && (
            <ItemMedia>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                alt=""
                width={cover.width}
                height={cover.height}
                loading={cover.loading}
                decoding={cover.decoding}
                srcSet={cover.srcSet}
                src={cover.src}
                className="size-28 rounded-lg object-cover"
              />
            </ItemMedia>
          )}
          <ItemFooter className="no-scrollbar min-w-0 scroll-fade-r justify-start gap-1 overflow-x-auto scroll-fade-4">
            <EventPriceBadge
              className="shrink-0 font-heading font-medium whitespace-nowrap"
              minPrice={toPriceNumber(event.priceMin)}
              maxPrice={toPriceNumber(event.priceMax)}
            />
            {event.categories.map(({ notionId, name, color }) => (
              <Badge
                key={notionId}
                data-event-category-color={color}
                className="shrink-0 font-heading font-medium whitespace-nowrap"
              >
                {name}
              </Badge>
            ))}
          </ItemFooter>
        </a>
      }
    />
  )
}
