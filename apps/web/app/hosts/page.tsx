import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ItemGroup } from "@/components/ui/item"
import { paginateItems, parsePageParam } from "@/lib/pagination"
import { LinkBackwardIcon, UsersRoundIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { database, normalizeSearchQuery, searchHostIds } from "@lesslonely/db"
import Link from "next/link"
import { PaginationBar } from "../pagination-bar"
import { SearchDialog } from "../search-dialog"
import { HostItem } from "./host-item"

export const dynamic = "force-dynamic"

export default async function HostsPage({ searchParams }: PageProps<"/hosts">) {
  const rawParams = await searchParams
  const rawQ = typeof rawParams.q === "string" ? rawParams.q : ""
  const q = normalizeSearchQuery(rawQ)
  const requestedPage = parsePageParam(rawParams.page)
  const db = database()

  let hosts: Array<{
    notionId: string
    name: string
    description: string
    displayPictureUrls: string[]
  }> = []

  if (q) {
    const matches = await searchHostIds(db, q)
    if (matches.length > 0) {
      const rankOrder = new Map(
        matches.map((match, index) => [match.notionId, index])
      )
      const fetched = await db.host.findMany({
        where: {
          hasNotionPage: true,
          notionId: { in: matches.map((match) => match.notionId) },
        },
        select: {
          notionId: true,
          name: true,
          description: true,
          displayPictureUrls: true,
        },
      })
      hosts = fetched.sort(
        (a, b) =>
          (rankOrder.get(a.notionId) ?? 0) - (rankOrder.get(b.notionId) ?? 0)
      )
    }
  } else {
    hosts = await db.host.findMany({
      where: { hasNotionPage: true },
      select: {
        notionId: true,
        name: true,
        description: true,
        displayPictureUrls: true,
      },
      orderBy: [{ name: "asc" }, { notionId: "asc" }],
    })
  }

  const pagination = paginateItems(hosts, requestedPage, 18)
  const searchSummary = q
    ? `${hosts.length} ${hosts.length === 1 ? "host" : "hosts"} matching “${q}”`
    : null

  return (
    <main className="flex w-full max-w-xl flex-col gap-5">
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
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2
              id="hosts-heading"
              className="font-heading text-xl font-semibold"
            >
              All hosts
            </h2>
            <span className="font-heading text-xs font-medium text-muted-foreground">
              {hosts.length}
            </span>
          </div>
          <SearchDialog
            basePath="/hosts"
            initialQuery={q}
            scope="hosts"
            placeholder="Search hosts or communities…"
          />
        </div>

        {searchSummary && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            {searchSummary}
          </p>
        )}

        {pagination.items.length > 0 ? (
          <div className="flex flex-col gap-4">
            <ItemGroup aria-labelledby="hosts-heading">
              {pagination.items.map((host) => (
                <HostItem key={host.notionId} host={host} role="listitem" />
              ))}
            </ItemGroup>
            <PaginationBar
              basePath="/hosts"
              params={{ q: q || null }}
              page={pagination.page}
              totalPages={pagination.totalPages}
              totalItems={pagination.totalItems}
              startItem={pagination.startItem}
              endItem={pagination.endItem}
              itemLabel="hosts"
              pageNumbers={pagination.pageNumbers}
            />
          </div>
        ) : (
          <Empty className="border bg-card/85 backdrop-blur-sm">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HugeiconsIcon icon={UsersRoundIcon} aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                {q ? `No hosts match “${q}”.` : "No hosts yet."}
              </EmptyTitle>
              {q && (
                <EmptyDescription>
                  Try another spelling or clear your search to browse all hosts.
                </EmptyDescription>
              )}
            </EmptyHeader>
            {q && (
              <Button
                variant="secondary"
                size="sm"
                nativeButton={false}
                role="link"
                className="font-heading font-medium"
                render={<Link href="/hosts" />}
              >
                Clear search
              </Button>
            )}
          </Empty>
        )}
      </div>
    </main>
  )
}
