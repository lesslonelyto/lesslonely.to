import { database } from "../lib/db.ts"
import { syncNotion } from "../lib/notion-sync.ts"

try {
  console.log(await syncNotion())
} finally {
  if (process.env.DATABASE_URL) await database().$disconnect()
}
