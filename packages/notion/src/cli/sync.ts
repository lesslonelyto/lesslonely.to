import { database } from "@lesslonely/db"
import { syncNotion } from "../sync.ts"

try {
  console.log(await syncNotion())
} finally {
  if (process.env.DATABASE_URL) await database().$disconnect()
}
