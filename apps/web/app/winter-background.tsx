"use client"

import { useEffect, useRef, useState } from "react"

export function WinterBackground() {
  const background = useRef<HTMLVideoElement>(null)
  const snowflakes = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    const video = background.current
    if (!video || video.paused || video.readyState < 2) return
    queueMicrotask(() => {
      setPlaying(true)
      void snowflakes.current?.play().catch(() => {})
    })
  }, [])

  return (
    <div
      aria-hidden="true"
      className="winter-background pointer-events-none fixed inset-0 -z-10"
    >
      <video
        ref={background}
        autoPlay
        muted
        loop
        playsInline
        preload="metadata"
        data-playing={playing}
        onPlaying={() => {
          setPlaying(true)
          void snowflakes.current?.play().catch(() => {})
        }}
        onPause={() => {
          setPlaying(false)
          snowflakes.current?.pause()
        }}
        onError={() => {
          setPlaying(false)
          snowflakes.current?.pause()
        }}
        className="size-full object-cover opacity-0 data-[playing=true]:opacity-100 motion-reduce:hidden dark:brightness-30"
      >
        <source
          src="https://assets.partiful.com/backgrounds/winterWonderland/web.mp4?v=1"
          type="video/mp4"
          media="(prefers-reduced-motion: no-preference)"
        />
      </video>
      <video
        ref={snowflakes}
        muted
        loop
        playsInline
        preload="none"
        data-playing={playing}
        className="absolute inset-0 size-full object-cover opacity-0 data-[playing=true]:opacity-100 motion-reduce:hidden"
      >
        <source
          src="https://assets.partiful.com/animations/snowflakes/web.mov"
          type="video/mp4;codecs=hvc1"
          media="(prefers-reduced-motion: no-preference)"
        />
        <source
          src="https://assets.partiful.com/animations/snowflakes/web.webm"
          type="video/webm"
          media="(prefers-reduced-motion: no-preference)"
        />
      </video>
    </div>
  )
}
