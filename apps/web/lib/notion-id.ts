const NOTION_ID_PATTERN = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

/** Guards UUID columns from arbitrary route params before they reach Postgres. */
export const isNotionId = (value: string) => NOTION_ID_PATTERN.test(value)
