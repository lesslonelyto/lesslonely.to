"use client"

import { useEffect, useRef, useState } from "react"
import { preconnect } from "react-dom"

function useVideoPlayback() {
  const ref = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    // Autoplay may have started before hydration attached the event handlers.
    const video = ref.current
    if (video && !video.paused && video.readyState >= 2) {
      queueMicrotask(() => setPlaying(true))
    }
  }, [])

  return {
    playing,
    props: {
      ref,
      autoPlay: true,
      muted: true,
      loop: true,
      playsInline: true,
      onPlaying: () => setPlaying(true),
      onPause: () => setPlaying(false),
      onError: () => setPlaying(false),
    },
  }
}

export function WinterBackground() {
  preconnect("https://assets.partiful.com")
  const background = useVideoPlayback()
  const snowflakes = useVideoPlayback()

  return (
    <div
      aria-hidden="true"
      className="winter-background pointer-events-none fixed inset-0 -z-10"
    >
      <video
        {...background.props}
        data-playing={background.playing}
        className="size-full object-cover opacity-0 data-[playing=true]:opacity-100 motion-reduce:hidden dark:brightness-30"
      >
        <source
          src="https://assets.partiful.com/backgrounds/winterWonderland/web.mp4?v=1"
          type="video/mp4"
          media="(prefers-reduced-motion: no-preference)"
        />
      </video>
      <video
        {...snowflakes.props}
        data-playing={(background.playing && snowflakes.playing) || null}
        className="absolute inset-0 size-full object-cover opacity-0 data-playing:opacity-100 motion-reduce:hidden"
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
