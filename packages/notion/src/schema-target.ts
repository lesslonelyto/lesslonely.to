import { SCHEMA_SOURCES } from "./contract.ts"

export const usage = `Usage: bun run notion:schema <${Object.keys(SCHEMA_SOURCES).join("|")}> | --data-source-id <id> | --database-id <id>`

export function parseSchemaTarget(args: string[]) {
  const [name, id] = args
  if (args.length === 1 && Object.hasOwn(SCHEMA_SOURCES, name)) {
    return {
      collection: "data_sources",
      id: SCHEMA_SOURCES[name as keyof typeof SCHEMA_SOURCES].sourceId,
    }
  }
  if (args.length === 2 && id) {
    if (name === "--data-source-id") return { collection: "data_sources", id }
    if (name === "--database-id") return { collection: "databases", id }
  }
  return null
}
