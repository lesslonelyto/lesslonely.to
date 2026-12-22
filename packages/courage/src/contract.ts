/**
 * Mirrors lesslonely.to's declarative Notion schema contract (`packages/notion/src/contract.ts`).
 * Uses stable Notion property IDs so column renames in Notion do not break queries or drift checks.
 */
export const NOTION_API_VERSION = "2026-12-01"
export const TORONTO_TIMEZONE = "America/Toronto"

export type NotionPropertyType =
  | "title"
  | "rich_text"
  | "date"
  | "relation"
  | "multi_select"
  | "select"
  | "files"
  | "url"
  | "place"
  | "number"
  | "status"
  | "email"
  | "phone_number"

export type NotionFieldSpec = readonly [id: string, type: NotionPropertyType]

export type NotionSourceContract<
  Fields extends Readonly<Record<string, NotionFieldSpec>> = Readonly<
    Record<string, NotionFieldSpec>
  >,
> = {
  readonly label: string
  readonly sourceId: string
  readonly fields: Fields
}

export const LESSLONELY_NOTION_SOURCES = {
  events: {
    label: "Events",
    sourceId: "42bd87c5-7a36-8007-af63-000b33dc807c",
    fields: {
      name: ["title", "title"],
      description: ["skill_description", "rich_text"],
      when: ["%3Cz%3BK", "date"],
      series: ["Fo%7C~", "relation"],
      hosts: ["LjUn", "relation"],
      categories: ["%5BtHE", "multi_select"],
      type: ["%5EKJh", "select"],
      coverImages: ["MxV%3B", "files"],
      url: ["bCkJ", "url"],
      place: ["fzXy", "place"],
      priceMax: ["kekP", "number"],
      priceMin: ["qOEM", "number"],
    },
  },
  series: {
    label: "Event Series",
    sourceId: "430d87c5-7a36-8061-bfcb-000b5c41aaa7",
    fields: {
      name: ["title", "title"],
      description: ["skill_description", "rich_text"],
      hosts: ["le%3C%7B", "relation"],
      events: ["Kosi", "relation"],
    },
  },
  hosts: {
    label: "Hosts",
    sourceId: "430d87c5-7a36-80ff-a3f4-000bd71f4dd6",
    fields: {
      name: ["title", "title"],
      type: ["dtLH", "select"],
      description: ["M%5Eyd", "rich_text"],
      instagramUrl: ["axg%3E", "url"],
      lumaCalendarUrl: ["%3D%3Bj%3F", "url"],
      websiteUrl: ["cRJ%40", "url"],
      displayPictures: ["skill_files", "files"],
    },
  },
} as const satisfies Record<string, NotionSourceContract>

export type LessLonelySourceKey = keyof typeof LESSLONELY_NOTION_SOURCES

/**
 * Operational `Get Involved Form Submissions` data source (internal #ops / vibe checks only — never public).
 */
export const LESSLONELY_GET_INVOLVED_SOURCE = {
  label: "Get Involved Form Submissions",
  sourceId: "437d87c5-7a36-80c5-8870-000b13b01908",
  fields: {
    respondentName: ["title", "title"],
    status: ["%5DNlx", "status"],
    involvementTypes: ["nF%3Fw", "multi_select"],
    gatheringName: ["pfeY", "rich_text"],
    url: ["HzCp", "url"],
    contact: ["uQ%3Ay", "rich_text"],
    contactEmail: ["W%7Cmm", "email"],
    contactPhone: ["ELzP", "phone_number"],
  },
} as const satisfies NotionSourceContract
