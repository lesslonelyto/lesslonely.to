const baseUrl = (process.env.WAHA_BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/+$/,
  ""
)

export {}
const apiKey = process.env.WAHA_API_KEY?.trim()
const session = process.env.WAHA_SESSION?.trim() || "default"

const headers: Record<string, string> = {}
if (apiKey) headers["x-api-key"] = apiKey

const res = await fetch(
  `${baseUrl}/api/${encodeURIComponent(session)}/groups?limit=50`,
  {
    headers,
    signal: AbortSignal.timeout(10_000),
  }
)
if (!res.ok) {
  console.error(
    `WAHA /groups failed (${res.status}): ${(await res.text()).slice(0, 200)}`
  )
  process.exit(1)
}

const groups = (await res.json()) as Array<{
  id?: string
  JID?: string
  subject?: string
  Name?: string
}>
console.table(
  groups.map((g) => ({
    jid: g.id ?? g.JID ?? "",
    name: g.subject ?? g.Name ?? "",
  }))
)

const targetGroup = process.argv[2]
if (targetGroup) {
  const pRes = await fetch(
    `${baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(targetGroup)}/participants/v2`,
    { headers, signal: AbortSignal.timeout(10_000) }
  )
  if (!pRes.ok) {
    console.error(
      `WAHA participants/v2 failed (${pRes.status}): ${(await pRes.text()).slice(0, 200)}`
    )
    process.exit(1)
  }
  const participants = (await pRes.json()) as Array<{
    id?: string
    pn?: string
    role?: string
  }>
  console.log(`\nParticipants in ${targetGroup}:`)
  console.table(participants)
}
