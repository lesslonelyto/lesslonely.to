import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { handleInvitationEvent } from "./invitations.ts"

const id = "11111111-1111-1111-1111-111111111111"
const env = {
  NODE_ENV: "test",
  NOTION_WEBHOOK_SECRET: "secret",
  NOTION_TOKEN: "test",
  RESEND_API_KEY: "test",
  INVITATIONS_START_AT: "2026-12-01T00:00:00Z",
} as const
function trigger(
  type = "page.created",
  valid = true,
  config: NodeJS.ProcessEnv = env
) {
  const body = JSON.stringify({ type, entity: { type: "page", id } })
  const signature = createHmac("sha256", valid ? "secret" : "wrong")
    .update(body)
    .digest("hex")
  return handleInvitationEvent(
    new Request("https://example.org", {
      method: "POST",
      body,
      headers: { "X-Notion-Signature": "sha256=" + signature },
    }),
    config
  )
}

test("signed Notion events gate sends and retry failed writes with a stable key", async (t) => {
  const fields = {
    name: { id: "title", type: "title", title: [{ plain_text: "Kai" }] },
    email: { id: "W%7Cmm", type: "email", email: "kai@example.org" },
    url: {
      id: "HzCp",
      type: "url",
      url: "https://tally.so/forms/o9bVDx/submissions/abc/preview?ignored=true",
    },
    status: { id: "%5DNlx", type: "status", status: { name: "Not Contacted" } },
    sent: { id: "~xkv", type: "date", date: null as null | object },
  }
  const row = {
    in_trash: false,
    created_time: "2026-12-02T00:00:00Z",
    parent: { data_source_id: "437d87c5-7a36-80c5-8870-000b13b01908" },
    properties: fields,
  }
  const calls: string[] = []
  let failSend = true,
    failWrite = true
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      calls.push(request.method)
      if (request.method === "GET") {
        assert.equal(request.url, "https://api.notion.com/v1/pages/" + id)
        return Response.json(row)
      }
      const body = await request.json()
      if (request.method === "POST") {
        assert.equal(request.headers.get("Idempotency-Key"), "invitation/" + id)
        assert.deepEqual(body.to, ["kai@example.org"])
        assert.equal(body.template.variables.respondentName, "Kai")
        return failSend
          ? Response.json({ name: "error" }, { status: 422 })
          : Response.json({ id: "email" })
      }
      assert.equal(body.properties["%5DNlx"].status.name, "Invitation Sent")
      assert.ok(Date.parse(body.properties["~xkv"].date.start))
      if (failWrite) return new Response(null, { status: 500 })
      fields.sent.date = body.properties["~xkv"].date
      return Response.json({})
    }
  )
  assert.equal((await trigger(undefined, false)).status, 401)
  await trigger("page.content_updated")
  assert.equal(
    (await trigger(undefined, true, { ...env, INVITATIONS_START_AT: "" }))
      .status,
    503
  )
  assert.deepEqual(calls, [])
  for (const [obj, key, value] of [
    [row, "created_time", "2025-01-01"],
    [row.parent, "data_source_id", "other"],
    [fields.status.status, "name", "Invitation Sent"],
    [fields.email, "email", null],
    [fields.name, "title", []],
    [fields.url, "url", "https://tally.so/forms/other/submissions/abc/preview"],
    [
      fields.url,
      "url",
      "https://example.org/forms/o9bVDx/submissions/abc/preview",
    ],
  ] as const) {
    const old = Reflect.get(obj, key)
    Reflect.set(obj, key, value)
    assert.equal((await trigger()).status, 204)
    Reflect.set(obj, key, old)
  }
  assert.ok(calls.every((method) => method === "GET"))
  calls.length = 0
  assert.equal((await trigger()).status, 502)
  assert.deepEqual(calls, ["GET", "POST"])
  failSend = false
  assert.equal((await trigger("page.properties_updated")).status, 502)
  failWrite = false
  assert.equal((await trigger()).status, 204)
  assert.equal((await trigger()).status, 204)
  assert.deepEqual(calls.slice(2), [
    "GET",
    "POST",
    "PATCH",
    "GET",
    "POST",
    "PATCH",
    "GET",
  ])
})
