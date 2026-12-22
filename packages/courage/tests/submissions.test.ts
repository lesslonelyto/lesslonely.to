import { expect, test } from "bun:test"
import { LessLonelyNotionClient } from "../src/notion-client.ts"
import {
  buildSubmissionCard,
  VIBE_CHECK_POLL_OPTIONS,
} from "../src/submissions.ts"

const columns = (extra: Record<string, { type: string }>) => ({
  "Respondent Name": { type: "title" },
  "About the Gathering": { type: "rich_text" },
  "Name of Gathering": { type: "rich_text" },
  ...extra,
})

async function savedProperties(properties: Record<string, { type: string }>) {
  let body: any
  const client = new LessLonelyNotionClient({
    apiKey: "k",
    getInvolvedDataSourceId: "sandbox",
    fetchImpl: (async (url: string, init: RequestInit) => {
      if (init.method === "POST") body = JSON.parse(String(init.body))
      return Response.json(
        String(url).includes("/data_sources/") ? { properties } : { id: "p" }
      )
    }) as unknown as typeof fetch,
  })
  await client.createGetInvolvedSubmission({
    respondentName: "Sam",
    gatheringName: "Soup Sunday",
    details: {
      about: "Free soup",
      days: ["Weekend"],
      gatheringFrequency: "Every week",
      source: "Form",
    },
  })
  return body.properties
}

test("saves the extra answers, and keeps the gathering's name out of its description column", async () => {
  const saved = await savedProperties(
    columns({
      Days: { type: "multi_select" },
      "Gathering Frequency": { type: "select" },
      Source: { type: "select" },
    })
  )
  expect(saved["Name of Gathering"].rich_text[0].text.content).toBe(
    "Soup Sunday"
  )
  expect(saved["About the Gathering"].rich_text[0].text.content).toBe(
    "Free soup"
  )
  expect(saved.Days).toEqual({ multi_select: [{ name: "Weekend" }] })
  expect(saved["Gathering Frequency"]).toEqual({
    select: { name: "Every week" },
  })
  expect(saved.Source).toEqual({ select: { name: "Form" } })
})

test("skips answers the database has no column for", async () => {
  expect(Object.keys(await savedProperties(columns({}))).sort()).toEqual([
    "About the Gathering",
    "Name of Gathering",
    "Respondent Name",
  ])
})

test("the card links to Notion for contact details and never shows them; the poll only asks for a decision", () => {
  const card = buildSubmissionCard(
    {
      submissionId: "s",
      name: "Sam *x*",
      involvementTypes: [
        "Step up as a supporter of new or existing gatherings",
      ],
      email: "sam@example.com",
      phone: "4165550100",
      details: { about: "Text 416-555-0100 or sam@example.com" },
    },
    "https://notion.test/p"
  )
  expect(card).toContain("New supporter wants to join:* Sam x")
  expect(card).toContain("https://notion.test/p")
  expect(card).not.toMatch(/sam@example|4165550100|555-0100/)
  expect(VIBE_CHECK_POLL_OPTIONS.map((o) => o.label)).toEqual([
    "Mark Vibe Passed",
    "Mark Vibe Failed",
    "Dismiss",
  ])
})
