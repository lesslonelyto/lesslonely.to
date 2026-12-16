import { formatRelativeEventTime, torontoDateTime } from "@/lib/toronto"
import { cn } from "cn"
import type { ComponentProps, FC } from "react"

type EventTimeProps = Omit<
  ComponentProps<"time">,
  "children" | "dangerouslySetInnerHTML" | "dateTime"
> & {
  startsAt: Date
  endsAt?: Date | null
  showRelative?: boolean
}

export const EventTime: FC<EventTimeProps> = ({
  startsAt,
  endsAt,
  showRelative = true,
  className,
  ...otherProps
}) => {
  const relative = showRelative
    ? formatRelativeEventTime(startsAt, { endsAt })
    : null
  const isSoon =
    relative !== null &&
    (relative === "Happening now" ||
      relative === "Starting now" ||
      relative.startsWith("Starts in"))

  return (
    <time
      {...otherProps}
      dateTime={startsAt.toISOString()}
      className={cn("inline-flex flex-wrap items-center gap-x-1.5", className)}
    >
      <span className="whitespace-nowrap">
        {torontoDateTime(startsAt).toFormat("h:mm a", { locale: "en-US" })}
      </span>
      {relative && (
        <>
          <span aria-hidden="true">·</span>
          <span
            className={cn(
              "whitespace-nowrap",
              isSoon && "font-semibold text-primary"
            )}
          >
            {relative}
          </span>
        </>
      )}
    </time>
  )
}
