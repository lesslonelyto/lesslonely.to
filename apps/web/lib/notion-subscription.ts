export async function handleNotionSubscription(
  verificationToken: string,
  env: NodeJS.ProcessEnv
) {
  const {
    NOTION_SETUP_VERCEL_TOKEN: token,
    VERCEL_PROJECT_ID: project,
    VERCEL_PROJECT_NAME: name,
    VERCEL_DEPLOYMENT_ID: deploymentId,
    NOTION_SETUP_TEAM_ID: team,
  } = env
  if (!token || !project || !name || !deploymentId || !team) return 503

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
        value: verificationToken,
        type: "encrypted",
        target: ["production"],
      }
    )
    if (result.status === 409) return 409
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
    return 200
  } catch {
    console.error("Notion subscription setup failed", stage)
    return 502
  }
}
