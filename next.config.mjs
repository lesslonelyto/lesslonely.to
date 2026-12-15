import { eventbriteImageOrigin } from "./lib/event-cover-origin.mjs"

/** @type {import("next").NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: new URL(eventbriteImageOrigin).hostname,
        port: "",
      },
    ],
  },
  experimental: {
    turbopackPluginRuntimeStrategy: "workerThreads",
  },
}

export default nextConfig
