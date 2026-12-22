import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { handleNotionSubscription } from "./notion-subscription.ts"

const key = "a".repeat(64)
const secret = "secret_" + "b".repeat(43)
const env = {
  NODE_ENV: "test",
  VERCEL_ENV: "production",
  NOTION_WEBHOOK_SETUP_SECRET: key,
  NOTION_SETUP_VERCEL_TOKEN: "test",
  VERCEL_PROJECT_ID: "prj_test",
  VERCEL_DEPLOYMENT_ID: "dpl_test",
  VERCEL_PROJECT_NAME: "test",
  NOTION_SETUP_TEAM_ID: "team_test",
} as const
function setup(config: NodeJS.ProcessEnv = env, path = key, value = secret) {
  return handleNotionSubscription(
    new Request("https://example.org", {
      method: "POST",
      body: JSON.stringify({ verification_token: value }),
    }),
    path,
    config
  )
}
test("only production with the correct setup key may initialize once", async (t) => {
  let created = false
  let deployments = 0
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async (url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      assert.equal(url.origin, "https://api.vercel.com")
      assert.equal(url.searchParams.get("teamId"), "team_test")
      if (url.pathname === "/v10/projects/prj_test/env") {
        assert.equal(url.searchParams.get("upsert"), "false")
        assert.deepEqual(body, {
          key: "NOTION_WEBHOOK_SECRET",
          value: secret,
          type: "encrypted",
          target: ["production"],
        })
        if (created) return new Response(null, { status: 409 })
        created = true
        return Response.json({ created: { key: body.key } })
      }
      assert.equal(url.pathname, "/v13/deployments")
      assert.deepEqual(body, {
        deploymentId: "dpl_test",
        name: "test",
        target: "production",
      })
      deployments++
      return Response.json({ id: "dpl_next" })
    }
  )
  assert.equal((await setup({ ...env, VERCEL_ENV: "preview" })).status, 404)
  assert.equal((await setup(env, "b".repeat(64))).status, 404)
  assert.equal((await setup(env, key, "bad")).status, 400)
  const configured = {
    ...env,
    NOTION_WEBHOOK_SECRET: secret,
    NOTION_WEBHOOK_SETUP_SECRET: undefined,
  }
  assert.equal((await setup(configured)).status, 401)
  const body = JSON.stringify({ type: "page.deleted" })
  const signature = createHmac("sha256", secret).update(body).digest("hex")
  assert.equal(
    (
      await handleNotionSubscription(
        new Request("https://example.org", {
          method: "POST",
          body,
          headers: { "X-Notion-Signature": "sha256=" + signature },
        }),
        key,
        configured
      )
    ).status,
    204
  )
  assert.equal(mock.mock.callCount(), 0)
  const results = await Promise.all([setup(), setup()])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  assert.equal(deployments, 1)
})
test("failed redeploy never deletes or replaces the signing secret", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async (url: URL) =>
    url.pathname.includes("/env")
      ? Response.json({ created: [{ key: "NOTION_WEBHOOK_SECRET" }] })
      : new Response(null, { status: 500 })
  )
  assert.equal((await setup()).status, 502)
  assert.equal(mock.mock.callCount(), 2)
})
