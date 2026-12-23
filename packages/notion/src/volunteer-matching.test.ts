import { test } from "node:test"
import assert from "node:assert/strict"
import {
  AmbiguousVolunteerError,
  linkOrCreateVolunteer,
} from "./get-involved-form-submissions.ts"

function volunteer(id: string, email: string | null, phone: string | null) {
  return {
    id,
    properties: {
      Email: { id: "Dv%40%3D", email },
      Phone: { id: "f%3DRt", phone_number: phone },
      Source: {
        id: "%3Fr%3Fs",
        multi_select: [{ name: "Calm Social Sign-Up Sheet" }],
      },
      Submission: {
        id: "%5Bdfc",
        relation: [{ id: "prior" }],
        has_more: false,
      },
    },
  }
}
const person = {
  name: "Example",
  email: "test@example.org",
  phone: "+14165550123",
}
for (const [scenario, row] of [
  ["email", volunteer("match", " TEST@EXAMPLE.ORG ", null)],
  ["phone", volunteer("match", "other@example.org", "(416) 555-0123")],
  ["both", volunteer("match", person.email, "1-416-555-0123")],
] as const) {
  test(`link volunteer by ${scenario} without overwriting other fields`, async (t) => {
    let writes = 0
    t.mock.method(
      globalThis,
      "fetch",
      async (input: string, init: RequestInit) => {
        if (input.includes("/query?"))
          return Response.json({
            results: [row],
            has_more: false,
            next_cursor: null,
          })
        assert.equal(input, "https://api.notion.com/v1/pages/match")
        assert.equal(init.method, "PATCH")
        assert.deepEqual(JSON.parse(String(init.body)), {
          properties: {
            "%5Bdfc": { relation: [{ id: "prior" }, { id: "new" }] },
            "%3Fr%3Fs": {
              multi_select: [
                { name: "Calm Social Sign-Up Sheet" },
                { name: "Tally Form" },
              ],
            },
          },
        })
        writes++
        return Response.json({})
      }
    )
    await linkOrCreateVolunteer("new", "token", person)
    assert.equal(writes, 1)
  })
}
test("conflicting matches on separate pages prevent writes", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, init: RequestInit) => {
      assert.ok(input.includes("/query?"))
      return Response.json(
        JSON.parse(String(init.body)).start_cursor === "next"
          ? {
              results: [volunteer("b", null, person.phone)],
              has_more: false,
              next_cursor: null,
            }
          : {
              results: [volunteer("a", person.email, null)],
              has_more: true,
              next_cursor: "next",
            }
      )
    }
  )
  await assert.rejects(
    linkOrCreateVolunteer("new", "token", person),
    AmbiguousVolunteerError
  )
})
