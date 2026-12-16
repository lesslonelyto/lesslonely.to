import assert from "node:assert/strict"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../generated/prisma/client.ts"

export {
  buildPrefixTsQuery,
  normalizeSearchQuery,
  searchEventIds,
  searchHostIds,
  type SearchMatch,
} from "./search.ts"
export { Prisma, PrismaClient } from "../generated/prisma/client.ts"
export type {
  Event,
  EventCategory,
  EventSeries,
  Host,
} from "../generated/prisma/client.ts"

const processGlobal = globalThis as typeof globalThis & {
  calendarDatabase?: PrismaClient
}

export function database() {
  assert(process.env.DATABASE_URL, "DATABASE_URL is required.")
  processGlobal.calendarDatabase ??= new PrismaClient({
    adapter: new PrismaPg({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5000,
    }),
  })
  return processGlobal.calendarDatabase
}
