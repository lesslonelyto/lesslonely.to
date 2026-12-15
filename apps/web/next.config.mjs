import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { eventbriteImageOrigin } from "./lib/event-cover-origin.mjs"

// Load monorepo root .env.local for local dev when running Next.js from apps/web.
if (
  !process.env.VERCEL &&
  !existsSync(resolve(import.meta.dirname, ".env.local"))
) {
  const rootEnv = resolve(import.meta.dirname, "../../.env.local")
  if (existsSync(rootEnv)) {
    loadEnvFile(rootEnv)
  }
}

/** @type {import("next").NextConfig} */
const nextConfig = {
  transpilePackages: ["@lesslonely/db", "@lesslonely/notion"],
  redirects() {
    return [
      {
        source: "/join",
        destination: "https://tally.so/r/o9bVDx",
        permanent: false,
      },
      {
        source: "/donate",
        destination:
          "https://www.zeffy.com/en-CA/donation-form/a-less-lonely-toronto-winter",
        permanent: false,
      },
      {
        source: "/newsletter",
        destination: "https://lesslonelyto.substack.com/",
        permanent: false,
      },
    ]
  },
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
