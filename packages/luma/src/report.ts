import type { SyncPlan } from "./plan.ts"

export function formatPlan(plan: SyncPlan): string {
  const lines = [
    "# What Notion would need to match Luma",
    "",
    `${plan.unchanged} upcoming events already match. Nothing here has been written to Notion.`,
    "",
    `## Update ${plan.updates.length}`,
    "",
  ]
  for (const update of plan.updates) {
    lines.push(`### ${update.name}`, update.url, "")
    for (const [field, { from, to }] of Object.entries(update.changes)) {
      lines.push(`- ${field}: ${from || "blank"} → ${to}`)
    }
    lines.push("")
  }
  lines.push(`## Add ${plan.creates.length}`, "")
  for (const { fields, ...create } of plan.creates) {
    lines.push(
      `### ${fields.name}`,
      create.url,
      "",
      `- when: ${fields.when.start} to ${fields.when.end ?? "unknown"}`,
      `- place: ${fields.place?.address ?? "blank"}`,
      `- price: ${fields.price.max ? `$${fields.price.max}` : "free or unknown"}`,
      `- description: ${create.description || "needs one"}`,
      `- categories: ${create.categories.join(", ") || "needs some"}`,
      ""
    )
  }
  lines.push(`## For a person to check (${plan.flags.length})`, "")
  for (const flag of plan.flags) {
    lines.push(`- ${flag.kind}: ${flag.name} (${flag.url}). ${flag.detail}`)
  }
  return `${lines.join("\n")}\n`
}
