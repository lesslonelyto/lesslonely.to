import { Button } from "@/components/ui/button"
import { database } from "@lesslonely/db"
import { withLumaSource } from "@/lib/luma-url"
import { isNotionId } from "@/lib/notion-id"
import { torontoStartOfDay } from "@/lib/toronto"
import {
  Calendar03Icon,
  InstagramIcon,
  Link03Icon,
  LinkBackwardIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import Image from "next/image"
import Link from "next/link"
import { notFound } from "next/navigation"
import { FollowCalendarMenu } from "../../calendar-menu"
import {
  EventTimeline,
  groupEventsByDay,
  timelineEventOrder,
  timelineEventSelect,
} from "../../event-timeline"

export const dynamic = "force-dynamic"

export default async function HostPage({
  params,
}: PageProps<"/hosts/[notionId]">) {
  const { notionId } = await params
  if (!isNotionId(notionId)) notFound()

  const host = await database().host.findUnique({
    where: { notionId, hasNotionPage: true },
    select: {
      name: true,
      description: true,
      type: true,
      displayPictureUrls: true,
      websiteUrl: true,
      instagramUrl: true,
      lumaCalendarUrl: true,
      events: {
        where: {
          hasNotionPage: true,
          url: { not: null },
          startsAt: { gte: torontoStartOfDay().toJSDate() },
        },
        select: timelineEventSelect,
        orderBy: timelineEventOrder,
      },
    },
  })
  if (!host) notFound()

  const [pictureUrl] = host.displayPictureUrls

  return (
    <main className="flex w-full max-w-xl flex-col gap-6">
      <Button
        variant="ghost"
        nativeButton={false}
        role="link"
        className="self-start"
        render={<Link href="/" />}
      >
        <HugeiconsIcon
          icon={LinkBackwardIcon}
          data-icon="inline-start"
          aria-hidden="true"
        />
        Back to events
      </Button>

      <div className="flex flex-col gap-4">
        {pictureUrl && (
          <Image
            src={pictureUrl}
            alt=""
            width={120}
            height={120}
            unoptimized
            className="self-center rounded-full"
          />
        )}
        <h2 className="text-center font-heading text-3xl font-bold">
          {host.name}
        </h2>
        {host.description && (
          <p className="text-center leading-tight text-balance">
            {host.description}
          </p>
        )}
      </div>

      <div className="flex flex-wrap justify-center gap-2">
        {host.websiteUrl && (
          <Button
            nativeButton={false}
            role="link"
            className="font-heading font-medium"
            render={<a href={host.websiteUrl} target="_blank" rel="noopener" />}
          >
            <HugeiconsIcon
              icon={Link03Icon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Website
          </Button>
        )}
        {host.instagramUrl && (
          <Button
            nativeButton={false}
            role="link"
            className="font-heading font-medium"
            render={
              <a href={host.instagramUrl} target="_blank" rel="noopener" />
            }
          >
            <HugeiconsIcon
              icon={InstagramIcon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Instagram
          </Button>
        )}
        {host.lumaCalendarUrl && (
          <Button
            nativeButton={false}
            role="link"
            className="font-heading font-medium"
            render={
              <a
                href={withLumaSource(host.lumaCalendarUrl)}
                target="_blank"
                rel="noopener"
              />
            }
          >
            <HugeiconsIcon
              icon={Calendar03Icon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Luma calendar
          </Button>
        )}
      </div>

      <section
        aria-labelledby="upcoming-events"
        className="flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="upcoming-events"
            className="font-heading text-xl font-semibold"
          >
            Upcoming events
          </h3>
          <FollowCalendarMenu
            follow={{
              path: `/hosts/${notionId}/calendar.ics`,
              title: `Follow ${host.name}`,
            }}
          />
        </div>
        {host.events.length > 0 ? (
          <EventTimeline days={groupEventsByDay(host.events)} dayHeading="h4" />
        ) : (
          <p className="text-foreground/80">No upcoming events right now.</p>
        )}
      </section>
    </main>
  )
}
