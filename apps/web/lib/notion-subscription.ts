import { timingSafeEqual } from "node:crypto"
import { handleInvitationEvent } from "./invitations.ts"

const reply = (status: number) => new Response(null, { status })
const setupKey = /^[a-f0-9]{64}$/

export async function handleNotionSubscription(
  request: Request,
  pathKey: string,
  env: NodeJS.ProcessEnv
) {
  // Notion keeps the original subscription URL after verification.
  if (env.NOTION_WEBHOOK_SECRET) return handleInvitationEvent(request, env)
  const expected = env.NOTION_WEBHOOK_SETUP_SECRET
  if (
    env.VERCEL_ENV !== "production" ||
    !expected ||
    !setupKey.test(expected) ||
    !setupKey.test(pathKey) ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(pathKey))
  )
    return reply(404)
  if (request.headers.has("X-Notion-Signature")) return reply(503)
  const {
    NOTION_SETUP_VERCEL_TOKEN: token,
    VERCEL_PROJECT_ID: project,
    VERCEL_PROJECT_NAME: name,
    VERCEL_DEPLOYMENT_ID: deploymentId,
    NOTION_SETUP_TEAM_ID: team,
  } = env
  if (!token || !project || !name || !deploymentId || !team) return reply(503)

  const payload = await request.json().catch(() => null)
  if (
    typeof payload?.verification_token !== "string" ||
    !/^secret_[A-Za-z0-9_-]{32,200}$/.test(payload.verification_token) ||
    Object.keys(payload).length !== 1
  )
    return reply(400)

  function post(path: string, body: object) {
    const url = new URL(path, "https://api.vercel.com")
    url.searchParams.set("teamId", team!)
    return fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
  }
  let stage = "create signing secret"
  try {
    // Other instances and previous deployments may still have an empty local env.
    // Let Vercel enforce uniqueness. Never update or redeploy on a conflict.
    const result = await post(
      `/v10/projects/${encodeURIComponent(project)}/env?upsert=false`,
      {
        key: "NOTION_WEBHOOK_SECRET",
        value: payload.verification_token,
        type: "encrypted",
        target: ["production"],
      }
    )
    if (result.status === 409) return reply(409)
    if (!result.ok) throw new Error()
    const data = await result.json()
    const created = Array.isArray(data.created) ? data.created[0] : data.created
    if (
      (created ?? data).key !== "NOTION_WEBHOOK_SECRET" ||
      data.error ||
      data.failed?.length
    )
      throw new Error()
    stage = "redeploy"
    const deployment = await post("/v13/deployments?forceNew=1", {
      deploymentId,
      name,
      target: "production",
    })
    if (!deployment.ok) throw new Error()
    return reply(200)
  } catch {
    console.error("Notion subscription setup failed", stage)
    return reply(502)
  }
}
