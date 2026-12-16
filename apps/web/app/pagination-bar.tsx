import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination"
import { buildPaginatedHref, type PageToken } from "@/lib/pagination"

type PaginationBarProps = {
  basePath: string
  params: Record<string, string | null | undefined>
  page: number
  totalPages: number
  totalItems: number
  startItem: number
  endItem: number
  itemLabel: string
  pageNumbers: PageToken[]
}

export function PaginationBar({
  basePath,
  params,
  page,
  totalPages,
  totalItems,
  startItem,
  endItem,
  itemLabel,
  pageNumbers,
}: PaginationBarProps) {
  if (totalPages <= 1) return null

  const prevHref =
    page > 1 ? buildPaginatedHref(basePath, params, page - 1) : null
  const nextHref =
    page < totalPages ? buildPaginatedHref(basePath, params, page + 1) : null

  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-border/70 bg-card/85 px-3 py-3 shadow-xs backdrop-blur-sm">
      <p className="font-heading text-xs font-medium text-muted-foreground">
        Showing {startItem}–{endItem} of {totalItems} {itemLabel} · Page {page}{" "}
        of {totalPages}
      </p>
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            {prevHref ? (
              <PaginationPrevious href={prevHref} className="font-heading" />
            ) : (
              <span
                aria-disabled="true"
                className="inline-flex h-8 items-center gap-1 px-2 font-heading text-sm text-muted-foreground/50 select-none"
              >
                <span className="hidden sm:inline">Previous</span>
                <span className="sm:hidden">Prev</span>
              </span>
            )}
          </PaginationItem>

          {pageNumbers.map((token, index) => (
            <PaginationItem key={`${token}-${index}`}>
              {token === "ellipsis" ? (
                <PaginationEllipsis />
              ) : (
                <PaginationLink
                  href={buildPaginatedHref(basePath, params, token)}
                  isActive={token === page}
                  className="font-heading"
                >
                  {token}
                </PaginationLink>
              )}
            </PaginationItem>
          ))}

          <PaginationItem>
            {nextHref ? (
              <PaginationNext href={nextHref} className="font-heading" />
            ) : (
              <span
                aria-disabled="true"
                className="inline-flex h-8 items-center gap-1 px-2 font-heading text-sm text-muted-foreground/50 select-none"
              >
                Next
              </span>
            )}
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  )
}
