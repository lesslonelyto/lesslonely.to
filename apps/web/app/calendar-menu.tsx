"use client"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { followLinks } from "@/lib/calendar-links"
import {
  AppleIcon,
  CalendarAdd01Icon,
  Copy01Icon,
  GoogleIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"
import { useState, type FC } from "react"

type FollowTarget = {
  /** Path of the .ics address on this site. */
  path: string
  title: string
}

const FollowItems: FC<{ follow: FollowTarget }> = ({ follow }) => {
  const [copied, setCopied] = useState(false)
  // The menu only renders after it opens in the browser, so location exists.
  const links = followLinks(follow.path, window.location.origin)

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(links.copy)
      setCopied(true)
    } catch {
      window.prompt("Copy this calendar link:", links.copy)
    }
  }

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="pb-1.5">
        <span className="block font-heading text-sm font-medium text-popover-foreground">
          {follow.title}
        </span>
        New dates and changes show up on their own.
      </DropdownMenuLabel>
      <DropdownMenuItem render={<a href={links.app} />}>
        <HugeiconsIcon icon={AppleIcon} aria-hidden="true" />
        Apple or Outlook
      </DropdownMenuItem>
      <DropdownMenuItem
        render={<a href={links.google} target="_blank" rel="noopener" />}
      >
        <HugeiconsIcon icon={GoogleIcon} aria-hidden="true" />
        Google Calendar
      </DropdownMenuItem>
      <DropdownMenuItem closeOnClick={false} onClick={copyLink}>
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          aria-hidden="true"
        />
        <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
      </DropdownMenuItem>
    </DropdownMenuGroup>
  )
}

/** Follows every event, one host, or one series from a calendar app. */
export const FollowCalendarMenu: FC<{
  follow: FollowTarget
  className?: string
  /** Shows only the icon on phones, to match a crowded toolbar. */
  compact?: boolean
}> = ({ follow, className, compact = false }) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={
        <Button
          variant="secondary"
          size="sm"
          aria-label={follow.title}
          className={cn("font-heading font-medium", className)}
        />
      }
    >
      <HugeiconsIcon
        icon={CalendarAdd01Icon}
        data-icon="inline-start"
        aria-hidden="true"
      />
      <span className={cn(compact && "hidden sm:inline")}>Follow</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      <FollowItems follow={follow} />
    </DropdownMenuContent>
  </DropdownMenu>
)

/** Saves one event, or follows the series it belongs to. */
export const EventCalendarMenu: FC<{
  event: { notionId: string; name: string; googleUrl: string }
  series: { notionId: string; name: string } | null
}> = ({ event, series }) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label={`Add ${event.name} to your calendar`}
          className="shrink-0 bg-muted/50"
        />
      }
    >
      <HugeiconsIcon icon={CalendarAdd01Icon} aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      <DropdownMenuGroup>
        <DropdownMenuLabel className="pb-1.5 font-heading text-sm font-medium text-popover-foreground">
          Add this event
        </DropdownMenuLabel>
        <DropdownMenuItem
          render={<a href={`/events/${event.notionId}/calendar.ics`} />}
        >
          <HugeiconsIcon icon={AppleIcon} aria-hidden="true" />
          Apple or Outlook
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<a href={event.googleUrl} target="_blank" rel="noopener" />}
        >
          <HugeiconsIcon icon={GoogleIcon} aria-hidden="true" />
          Google Calendar
        </DropdownMenuItem>
      </DropdownMenuGroup>
      {series && (
        <>
          <DropdownMenuSeparator />
          <FollowItems
            follow={{
              path: `/series/${series.notionId}/calendar.ics`,
              title: `Follow ${series.name}`,
            }}
          />
        </>
      )}
    </DropdownMenuContent>
  </DropdownMenu>
)
