import { torontoDateTime } from "@/lib/toronto"
import type { ComponentProps, FC } from "react"

type EventTimeProps = Omit<
  ComponentProps<"time">,
  "children" | "dangerouslySetInnerHTML" | "dateTime"
> & {
  startsAt: Date
}

export const EventTime: FC<EventTimeProps> = ({ startsAt, ...otherProps }) => (
  <time {...otherProps} dateTime={startsAt.toISOString()}>
    {torontoDateTime(startsAt).toFormat("h:mm a", { locale: "en-US" })}
  </time>
)
