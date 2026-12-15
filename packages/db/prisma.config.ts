import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { defineConfig } from "prisma/config"

for (const candidate of [".env.local", "../../.env.local"]) {
  const path = resolve(import.meta.dirname, candidate)
  if (existsSync(path)) {
    loadEnvFile(path)
    break
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
  },
})
