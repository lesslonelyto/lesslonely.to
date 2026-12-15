import type { ComponentProps } from "react"
import { cn } from "cn"

export function Badge({
  className,
  variant,
  ...props
}: ComponentProps<"span"> & { variant?: "ghost" }) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex max-w-full items-center rounded-md px-2 py-0.5 text-xs font-medium wrap-anywhere",
        variant === "ghost" && "bg-transparent text-foreground",
        className
      )}
      {...props}
    />
  )
}
