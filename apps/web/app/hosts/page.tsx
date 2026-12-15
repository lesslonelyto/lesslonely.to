import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ItemGroup } from "@/components/ui/item"
import { database } from "@lesslonely/db"
import { HostItem } from "./host-item"
import { Button } from "@/components/ui/button"
import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import { LinkBackwardIcon, UsersRoundIcon } from "@hugeicons/core-free-icons"

export const dynamic = "force-dynamic"

export default async function HostsPage() {
  const hosts = await database().host.findMany({
    where: { hasNotionPage: true },
    select: {
      notionId: true,
      name: true,
      description: true,
      displayPictureUrls: true,
    },
    orderBy: [{ name: "asc" }, { notionId: "asc" }],
  })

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
        <h2 id="hosts-heading" className="font-heading text-xl font-semibold">
          All hosts
        </h2>
        {hosts.length ? (
          <ItemGroup aria-labelledby="hosts-heading">
            {hosts.map((host) => (
              <HostItem key={host.notionId} host={host} role="listitem" />
            ))}
          </ItemGroup>
        ) : (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={UsersRoundIcon} aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No hosts yet.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </main>
  )
}
