import { getImageProps } from "next/image.js"
import type { ComponentPropsWithoutRef } from "react"
import { eventbriteImageOrigin } from "./event-cover-origin.mjs"

export function eventCoverProps(
  src: string,
  {
    width,
    height,
  }: {
    width: number
    height: number
  }
): ComponentPropsWithoutRef<"img"> | undefined {
  const url = URL.parse(src)
  if (!url || url.protocol !== "https:") return

  const props = { src, width, height, alt: "", loading: "lazy" as const }
  if (url.origin === "https://images.lumacdn.com") {
    const transformation = url.pathname.match(
      /^\/cdn-cgi\/image\/([^/]+)(\/.*)$/
    )
    const [, existingOptions, assetPath] = transformation ?? [
      "",
      "format=auto,fit=cover,quality=75",
      url.pathname,
    ]
    if (!/^\/(uploads|gallery-images)\/.+/.test(assetPath)) return props

    const options = existingOptions
      .split(",")
      .filter((option) => !/^(width|height|dpr)=/.test(option))
    const resize = (scale: number) => {
      const size = `dpr=1,width=${width * scale},height=${height * scale}`
      url.pathname = `/cdn-cgi/image/${[...options, size].join(",")}${assetPath}`
      return url.href
    }

    const standard = resize(1)
    return {
      ...props,
      src: standard,
      srcSet: `${standard} 1x, ${resize(2)} 2x`,
    }
  }

  if (url.origin === eventbriteImageOrigin) {
    return getImageProps(props).props
  }
  return props
}
