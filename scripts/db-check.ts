import assert from "node:assert/strict"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../generated/prisma/client.ts"

assert(process.env.DATABASE_URL, "Set DATABASE_URL in .env.local.")
const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
})
const db = new PrismaClient({ adapter })

try {
  const [row] = await db.$queryRaw<
    { server_version: string }[]
  >`SHOW server_version`
  console.log(`PostgreSQL ${row.server_version}`)
} finally {
  await db.$disconnect()
}
