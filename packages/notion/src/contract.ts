export const NOTION_API_VERSION = "2026-12-01"

/**
 * Approved Notion multi-select tag colors styled in apps/web/app/globals.css.
 * Keep in sync with [data-event-category-color="..."] rules (verified by design guardrails).
 */
export const NOTION_CATEGORY_COLORS = [
  "default",
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const

export type NotionCategoryColor = (typeof NOTION_CATEGORY_COLORS)[number]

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

/**
 * Declarative contract for the three One Less Lonely Winter Notion data sources.
 * Property mappings use stable Notion property IDs so column renames in Notion
 * do not break sync, while deletions or type changes are caught deterministically.
 */
export const NOTION_SOURCES = {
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
      hosts: ["le%3C%7B", "relation"],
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

export type NotionSourceKey = keyof typeof NOTION_SOURCES

// Operational data stays outside the calendar importer.
export const GET_INVOLVED_FORM_SUBMISSIONS = {
  sourceId: "437d87c5-7a36-80c5-8870-000b13b01908",
  fields: {
    name: ["title", "title"],
    email: ["W%7Cmm", "email"],
    tallyUrl: ["HzCp", "url"],
    tallyId: ["OP%3Dw", "rich_text"],
    submittedAt: ["%3Fj%7Bz", "date"],
    status: ["%5DNlx", "status"],
    sentAt: ["~xkv", "date"],
    involvement: ["nF%3Fw", "multi_select"],
  },
  labels: {
    initial: "Not contacted",
    invited: "Invitation sent",
    failed: "Couldn't contact",
    passed: "Vibe passed",
    supporter: "Step up as a supporter of new or existing gatherings",
  },
} as const

export const VOLUNTEERS = {
  sourceId: "43ed87c5-7a36-8183-8317-000b836c4917",
  fields: {
    name: "title",
    email: "Dv%40%3D",
    phone: "f%3DRt",
    source: "%3Fr%3Fs",
    status: "iGmd",
    sentAt: "axZh",
    submission: "%5Bdfc",
    availability: "TDbJ",
    notes: "An%7CA",
  },
  labels: {
    source: "Tally Form",
    invited: "Invited to WhatsApp group",
    failed: "Couldn't contact",
    initial: "Not contacted",
    availability: [
      "Once this winter",
      "Once a month",
      "A couple of times a month",
      "Once or twice a week",
      "Every day",
    ],
  },
} as const

export const SCHEMA_SOURCES = {
  ...NOTION_SOURCES,
  get_involved_form_submissions: GET_INVOLVED_FORM_SUBMISSIONS,
} as const
