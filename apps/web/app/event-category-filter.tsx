"use client"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { EventCategory } from "@lesslonely/db"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"

// Category IDs cannot contain null characters.
const ALL_CATEGORIES = "\0"

export function EventCategoryFilter({
  categories,
  categoryId,
}: {
  categories: Pick<EventCategory, "notionId" | "name" | "color">[]
  categoryId: string | null
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [open, setOpen] = useState(false)
  const categoryStrip = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const strip = categoryStrip.current
    const selected = strip?.querySelector('[aria-pressed="true"]')
    if (!strip || !selected) return

    const viewport = strip.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < viewport.left || item.right > viewport.right) {
      strip.scrollBy({
        left: item.left - viewport.left - (viewport.width - item.width) / 2,
      })
    }
  }, [categoryId])

  function selectCategory([next]: string[]) {
    const currentQuery = searchParams.toString()
    const params = new URLSearchParams(currentQuery)
    if (next && next !== ALL_CATEGORIES) params.set("category", next)
    else params.delete("category")
    params.delete("page")

    const query = params.toString()
    if (query !== currentQuery) {
      router.push(query ? `/?${query}` : "/", { scroll: false })
    }
  }

  const groupProps = {
    "aria-label": "Event categories",
    size: "sm",
    value: [categoryId ?? ALL_CATEGORIES],
  } as const
  const options = (
    <>
      <ToggleGroupItem
        value={ALL_CATEGORIES}
        className="rounded-lg font-heading"
      >
        All
      </ToggleGroupItem>
      {categories.map(({ notionId, name, color }) => (
        <ToggleGroupItem
          key={notionId}
          value={notionId}
          data-event-category-color={color}
          className="rounded-lg font-heading"
        >
          {name}
        </ToggleGroupItem>
      ))}
    </>
  )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className="flex min-w-0 items-center gap-2">
        <div
          ref={categoryStrip}
          className="no-scrollbar min-w-0 flex-1 scroll-fade-x overflow-x-auto px-1 py-1 scroll-fade-4"
        >
          <ToggleGroup
            {...groupProps}
            className="whitespace-nowrap"
            onValueChange={selectCategory}
          >
            {options}
          </ToggleGroup>
        </div>
        <DialogTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0 font-heading font-medium"
            />
          }
        >
          See all…
        </DialogTrigger>
      </div>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>All categories</DialogTitle>
        </DialogHeader>
        <ToggleGroup
          {...groupProps}
          className="max-w-full flex-wrap"
          onValueChange={(values) => {
            selectCategory(values)
            setOpen(false)
          }}
        >
          {options}
        </ToggleGroup>
      </DialogContent>
    </Dialog>
  )
}
