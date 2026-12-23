import { handleResendWebhook } from "./resend-webhook.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { handleNotionWebhookEvent } from "./notion-webhook.ts"

const id = "11111111-1111-1111-1111-111111111111"
const env = {
  NODE_ENV: "test",
  NOTION_WEBHOOK_SECRET: "secret",
  NOTION_TOKEN: "test",
  RESEND_API_KEY: "test",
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
  return handleNotionWebhookEvent(
    new Request("https://example.org", {
      method: "POST",
      body,
      headers: { "X-Notion-Signature": "sha256=" + signature },
    }),
    "a".repeat(64),
    config
  )
}

test("signed Notion events gate sends for older submissions by current fields and retry failed writes with a stable key", async (t) => {
  const fields = {
    name: { id: "title", type: "title", title: [{ plain_text: "Kai" }] },
    email: { id: "W%7Cmm", type: "email", email: "kai@example.org" },
    "Tally URL": {
      id: "HzCp",
      type: "url",
      url: "https://tally.so/forms/o9bVDx/submissions/abc/preview?ignored=true",
    },
    status: { id: "%5DNlx", type: "status", status: { name: "Not Contacted" } },
    sent: { id: "~xkv", type: "date", date: null as null | object },
  }
  const row = {
    in_trash: false,
    created_time: "2020-01-01T00:00:00Z",
    parent: { data_source_id: "437d87c5-7a36-80c5-8870-000b13b01908" },
    properties: fields,
  }
  const calls: string[] = []
  const comments: string[] = []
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
      if (request.url === "https://api.notion.com/v1/comments") {
        assert.equal(body.parent.page_id, id)
        comments.push(body.rich_text[0].text.content)
        return Response.json({})
      }
      if (request.method === "POST") {
        assert.equal(body.template.id, "get-involved-invitation-1")
        assert.deepEqual(body.tags, [
          { name: "get_involved_invitation", value: id },
        ])
        assert.equal(request.headers.get("Idempotency-Key"), "invitation/" + id)
        assert.deepEqual(body.to, ["kai@example.org"])
        assert.equal(body.template.variables.respondentName, "Kai")
        return failSend
          ? Response.json(
              { name: "error", message: "Invalid template" },
              { status: 422 }
            )
          : Response.json({ id: "email" })
      }
      if (body.properties["%5DNlx"].status.name === "Couldn't Reach") {
        fields.status.status.name = "Couldn't Reach"
        assert.equal(body.properties["~xkv"], undefined)
        return Response.json({})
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
    (await trigger(undefined, true, { ...env, RESEND_API_KEY: "" })).status,
    204
  )
  assert.deepEqual(calls, ["GET", "PATCH", "POST"])
  assert.match(comments[0], /key is missing/)
  fields.status.status.name = "Not Contacted"
  calls.length = 0
  for (const [obj, key, value] of [
    [row.parent, "data_source_id", "other"],
    [fields.status.status, "name", "Invitation Sent"],
    [fields.email, "email", null],
    [fields.name, "title", []],
    [
      fields["Tally URL"],
      "url",
      "https://tally.so/forms/other/submissions/abc/preview",
    ],
    [
      fields["Tally URL"],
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
  assert.equal((await trigger()).status, 204)
  assert.deepEqual(calls, ["GET", "POST", "PATCH", "POST"])
  assert.match(comments[1], /Invalid template/)
  assert.equal(fields.status.status.name, "Couldn't Reach")
  fields.status.status.name = "Not Contacted"
  calls.length = 0
  failSend = false
  assert.equal((await trigger("page.properties_updated")).status, 502)
  failWrite = false
  assert.equal((await trigger()).status, 204)
  assert.equal((await trigger()).status, 204)
  assert.deepEqual(calls, [
    "GET",
    "POST",
    "PATCH",
    "GET",
    "POST",
    "PATCH",
    "GET",
  ])
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify({
    type: "email.bounced",
    data: {
      tags: { get_involved_invitation: id },
      to: ["kai@example.org"],
      bounce: { message: "Mailbox missing" },
    },
  })
  const signature = createHmac("sha256", "signing")
    .update(`msg.${timestamp}.${body}`)
    .digest("base64")
  const bounce = (sig = signature) =>
    handleResendWebhook(
      new Request("https://example.org", {
        method: "POST",
        body,
        headers: {
          "svix-id": "msg",
          "svix-timestamp": timestamp,
          "svix-signature": "v1," + sig,
        },
      }),
      {
        ...env,
        RESEND_WEBHOOK_SECRET:
          "whsec_" + Buffer.from("signing").toString("base64"),
      }
    )
  calls.length = 0
  assert.equal(await bounce("invalid"), 401)
  assert.deepEqual(calls, [])
  fields.status.status.name = "Vibe Passed"
  assert.equal(await bounce(), 204)
  assert.deepEqual(calls, ["GET"])
  fields.status.status.name = "Invitation Sent"
  assert.equal(await bounce(), 204)
  assert.equal(fields.status.status.name, "Couldn't Reach")
  assert.match(comments[2], /Mailbox missing/)
  assert.equal(await bounce(), 204)
  assert.equal(comments.length, 3)
})

test("passed supporters import once from Tally, independently of Resend", async (t) => {
  const config = { ...env, RESEND_API_KEY: "", TALLY_API_KEY: "tally" }
  const run = () => trigger("page.properties_updated", true, config)
  const choices = [{ name: "Become an organizer of a new gathering" }]
  const status = { name: "Vibe Passed" }
  const row = {
    in_trash: false,
    parent: { data_source_id: "437d87c5-7a36-80c5-8870-000b13b01908" },
    properties: {
      title: { id: "title", type: "title", title: [] },
      email: { id: "W%7Cmm", type: "email", email: null },
      sent: { id: "~xkv", type: "date", date: { start: "2026-12-01" } },
      status: { id: "%5DNlx", type: "status", status },
      choices: { id: "nF%3Fw", type: "multi_select", multi_select: choices },
      "Tally URL": {
        id: "HzCp",
        type: "url",
        url: "https://tally.so/forms/o9bVDx/submissions/abc/preview",
      },
    },
  }
  let linked = false,
    reads = 0,
    writes = 0,
    queries = 0
  const submission = {
    id: "abc",
    formId: "o9bVDx",
    isCompleted: false,
    responses: [
      { questionId: "r0X1OX", answer: "Kai" },
      { questionId: "2b2yAM", answer: "kai@example.org" },
      { questionId: "lYOdQp", answer: "+14165550123" },
      { questionId: "QxGW71", answer: ["Once a month"] },
      { questionId: "96ey7X", answer: "Weekends" },
    ],
  }
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      if (request.url === "https://api.notion.com/v1/pages/" + id)
        return Response.json(row)
      if (request.url === "https://api.tally.so/forms/o9bVDx/submissions/abc") {
        reads++
        assert.equal(request.headers.get("Authorization"), "Bearer tally")
        return Response.json({ submission })
      }
      const body = await request.json()
      if (request.url.includes("/query?filter_properties="))
        return Response.json({
          results: [],
          has_more: false,
          next_cursor: null,
        })
      if (request.url.endsWith("/43ed87c5-7a36-8183-8317-000b836c4917/query")) {
        queries++
        assert.deepEqual(body.filter, {
          property: "%5Bdfc",
          relation: { contains: id },
        })
        return Response.json({ results: linked ? [{}] : [] })
      }
      assert.equal(request.url, "https://api.notion.com/v1/pages")
      assert.equal(request.method, "POST")
      assert.equal(
        body.parent.data_source_id,
        "43ed87c5-7a36-8183-8317-000b836c4917"
      )
      assert.deepEqual(body.properties, {
        title: { title: [{ text: { content: "Kai" } }] },
        "Dv%40%3D": { email: "kai@example.org" },
        "f%3DRt": { phone_number: "+14165550123" },
        "%5Bdfc": { relation: [{ id }] },
        "An%7CA": { rich_text: [{ text: { content: "Weekends" } }] },
        TDbJ: { select: { name: "Once a month" } },
        iGmd: { status: { name: "Not contacted" } },
        "%3Fr%3Fs": { multi_select: [{ name: "Tally Form" }] },
      })
      writes++
      linked = true
      return Response.json({})
    }
  )
  assert.equal((await run()).status, 204)
  choices.push({ name: "Step up as a supporter of new or existing gatherings" })
  status.name = "Vibe Failed"
  assert.equal((await run()).status, 204)
  status.name = "Vibe Passed"
  assert.equal((await trigger(undefined, true, env)).status, 503)
  assert.equal(queries, 0)
  assert.equal((await run()).status, 502)
  assert.equal(writes, 0)
  submission.isCompleted = true
  for (const result of await Promise.all([run(), run()]))
    assert.equal(result.status, 204)
  assert.equal((await run()).status, 204)
  assert.equal(writes, 1)
  assert.equal(reads, 2)
})
