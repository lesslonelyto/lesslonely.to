import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { cn } from "cn"
import Image from "next/image"
import Link from "next/link"
import type { ComponentProps } from "react"

type HostItemProps = Omit<
  ComponentProps<typeof Item>,
  "children" | "render"
> & {
  host: {
    notionId: string
    name: string
    description: string
    displayPictureUrls: string[]
  }
}

export function HostItem({ host, className, ...otherProps }: HostItemProps) {
  const [pictureUrl] = host.displayPictureUrls

  return (
    <Item
      variant="muted"
      className={cn("flex flex-nowrap items-center", className)}
      {...otherProps}
      render={<Link href={`/hosts/${host.notionId}`} />}
    >
      {pictureUrl && (
        <ItemMedia>
          <Image
            src={pictureUrl}
            alt=""
            width={64}
            height={64}
            className="size-12 rounded-full object-cover"
            unoptimized
          />
        </ItemMedia>
      )}
      <ItemContent className="min-w-0">
        <ItemTitle className="font-heading text-lg leading-[1.2] font-medium wrap-anywhere">
          <h3>{host.name}</h3>
        </ItemTitle>
        {host.description && (
          <ItemDescription className="wrap-anywhere">
            {host.description}
          </ItemDescription>
        )}
      </ItemContent>
    </Item>
  )
}
