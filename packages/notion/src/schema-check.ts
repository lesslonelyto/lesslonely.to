import {
  array,
  intersection,
  literal,
  record,
  string,
  type,
  unknown,
} from "superstruct"
import {
  NOTION_API_VERSION,
  NOTION_CATEGORY_COLORS,
  NOTION_SOURCES,
  type NotionSourceKey,
} from "./contract.ts"

const propertySchema = intersection([
  type({ id: string(), type: string() }),
  record(string(), unknown()),
])

const dataSourceSchema = type({
  object: literal("data_source"),
  properties: record(string(), propertySchema),
})

const categoryOptionsSchema = type({
  multi_select: type({
    options: array(type({ id: string(), name: string(), color: string() })),
  }),
})

export type DriftSeverity = "breaking" | "warning" | "info"

export type SchemaDriftFinding = {
  severity: DriftSeverity
  code:
    | "FETCH_FAILED"
    | "INVALID_RESPONSE"
    | "MISSING_PROPERTY"
    | "PROPERTY_TYPE_CHANGED"
    | "DUPLICATE_PROPERTY_ID"
    | "INVALID_CATEGORY_OPTIONS"
    | "UNKNOWN_CATEGORY_COLOR"
    | "EMPTY_CATEGORY_OPTIONS"
    | "UNMAPPED_PROPERTY"
  field?: string
  propertyId?: string
  propertyName?: string
  expected?: string
  actual?: string
  message: string
}

export type SourceSchemaCheckResult = {
  sourceKey: NotionSourceKey
  label: string
  sourceId: string
  ok: boolean
  mappedCount: number
  unmappedCount: number
  findings: SchemaDriftFinding[]
}

export type NotionSchemaCheckReport = {
  ok: boolean
  hasWarnings: boolean
  checkedAt: string
  apiVersion: string
  breakingCount: number
  warningCount: number
  infoCount: number
  sources: SourceSchemaCheckResult[]
}

const approvedCategoryColors = new Set<string>(NOTION_CATEGORY_COLORS)

export function validateDataSourceSchema(
  sourceKey: NotionSourceKey,
  rawResponse: unknown
): SourceSchemaCheckResult {
  const contract = NOTION_SOURCES[sourceKey]
  const findings: SchemaDriftFinding[] = []
  const [responseError, parsed] = dataSourceSchema.validate(rawResponse)

  if (responseError) {
    const path = responseError.path.length
      ? ` at ${responseError.path.join(".")}`
      : ""
    findings.push({
      severity: "breaking",
      code: "INVALID_RESPONSE",
      message: `Invalid Notion data_source payload for ${contract.label} (${contract.sourceId})${path}: expected ${responseError.refinement ?? responseError.type}.`,
    })
    return {
      sourceKey,
      label: contract.label,
      sourceId: contract.sourceId,
      ok: false,
      mappedCount: 0,
      unmappedCount: 0,
      findings,
    }
  }

  const byId = new Map<
    string,
    { name: string; id: string; type: string; raw: Record<string, unknown> }
  >()
  for (const [name, prop] of Object.entries(parsed.properties)) {
    if (byId.has(prop.id)) {
      findings.push({
        severity: "breaking",
        code: "DUPLICATE_PROPERTY_ID",
        propertyId: prop.id,
        propertyName: name,
        message: `Duplicate Notion property ID "${prop.id}" in ${contract.label}.`,
      })
    }
    byId.set(prop.id, { name, id: prop.id, type: prop.type, raw: prop })
  }

  const mappedIds = new Set<string>()
  let mappedCount = 0

  for (const [field, [expectedId, expectedType]] of Object.entries(
    contract.fields
  )) {
    mappedIds.add(expectedId)
    const found = byId.get(expectedId)
    if (!found) {
      findings.push({
        severity: "breaking",
        code: "MISSING_PROPERTY",
        field,
        propertyId: expectedId,
        expected: expectedType,
        message: `Missing required property "${field}" (ID: ${expectedId}, expected type: ${expectedType}) in ${contract.label}.`,
      })
      continue
    }

    if (found.type !== expectedType) {
      findings.push({
        severity: "breaking",
        code: "PROPERTY_TYPE_CHANGED",
        field,
        propertyId: expectedId,
        propertyName: found.name,
        expected: expectedType,
        actual: found.type,
        message: `Property "${field}" ("${found.name}", ID: ${expectedId}) in ${contract.label} changed type from "${expectedType}" to "${found.type}".`,
      })
      continue
    }

    mappedCount += 1

    if (sourceKey === "events" && field === "categories") {
      const [catErr, catParsed] = categoryOptionsSchema.validate(found.raw)
      if (catErr) {
        findings.push({
          severity: "breaking",
          code: "INVALID_CATEGORY_OPTIONS",
          field,
          propertyId: expectedId,
          propertyName: found.name,
          message: `Events Categories multi_select options schema is invalid in ${contract.label}: expected ${catErr.refinement ?? catErr.type}.`,
        })
      } else {
        const options = catParsed.multi_select.options
        if (options.length === 0) {
          findings.push({
            severity: "warning",
            code: "EMPTY_CATEGORY_OPTIONS",
            field,
            propertyId: expectedId,
            propertyName: found.name,
            message: `Events Categories property ("${found.name}") currently defines 0 options in Notion.`,
          })
        }
        for (const option of options) {
          if (!approvedCategoryColors.has(option.color)) {
            findings.push({
              severity: "warning",
              code: "UNKNOWN_CATEGORY_COLOR",
              field,
              propertyId: expectedId,
              propertyName: option.name,
              expected: NOTION_CATEGORY_COLORS.join(", "),
              actual: option.color,
              message: `Category "${option.name}" uses Notion color "${option.color}", which is not in NOTION_CATEGORY_COLORS (add styling in apps/web/app/globals.css).`,
            })
          }
        }
      }
    }
  }

  let unmappedCount = 0
  for (const prop of byId.values()) {
    if (!mappedIds.has(prop.id)) {
      unmappedCount += 1
      findings.push({
        severity: "info",
        code: "UNMAPPED_PROPERTY",
        propertyId: prop.id,
        propertyName: prop.name,
        actual: prop.type,
        message: `Unmapped Notion property "${prop.name}" (ID: ${prop.id}, type: ${prop.type}) in ${contract.label}.`,
      })
    }
  }

  const ok = !findings.some((finding) => finding.severity === "breaking")
  return {
    sourceKey,
    label: contract.label,
    sourceId: contract.sourceId,
    ok,
    mappedCount,
    unmappedCount,
    findings,
  }
}

export async function checkNotionSchemas(options: {
  token: string
  fetchImpl?: typeof fetch
  now?: () => Date
}): Promise<NotionSchemaCheckReport> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const checkedAt = (options.now ?? (() => new Date()))().toISOString()
  const sources: SourceSchemaCheckResult[] = []

  for (const sourceKey of Object.keys(NOTION_SOURCES) as NotionSourceKey[]) {
    const contract = NOTION_SOURCES[sourceKey]
    try {
      const response = await fetchFn(
        `https://api.notion.com/v1/data_sources/${contract.sourceId}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${options.token}`,
            "Notion-Version": NOTION_API_VERSION,
          },
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        }
      )

      if (!response.ok) {
        sources.push({
          sourceKey,
          label: contract.label,
          sourceId: contract.sourceId,
          ok: false,
          mappedCount: 0,
          unmappedCount: 0,
          findings: [
            {
              severity: "breaking",
              code: "FETCH_FAILED",
              actual: `HTTP ${response.status}`,
              message: `Failed to fetch Notion data source ${contract.label} (${contract.sourceId}): HTTP ${response.status}.`,
            },
          ],
        })
        continue
      }

      const payload = await response.json()
      sources.push(validateDataSourceSchema(sourceKey, payload))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      sources.push({
        sourceKey,
        label: contract.label,
        sourceId: contract.sourceId,
        ok: false,
        mappedCount: 0,
        unmappedCount: 0,
        findings: [
          {
            severity: "breaking",
            code: "FETCH_FAILED",
            message: `Error fetching Notion data source ${contract.label} (${contract.sourceId}): ${reason}`,
          },
        ],
      })
    }
  }

  let breakingCount = 0
  let warningCount = 0
  let infoCount = 0
  for (const source of sources) {
    for (const finding of source.findings) {
      if (finding.severity === "breaking") breakingCount += 1
      else if (finding.severity === "warning") warningCount += 1
      else infoCount += 1
    }
  }

  return {
    ok: breakingCount === 0,
    hasWarnings: warningCount > 0,
    checkedAt,
    apiVersion: NOTION_API_VERSION,
    breakingCount,
    warningCount,
    infoCount,
    sources,
  }
}

export function formatSchemaReportMarkdown(
  report: NotionSchemaCheckReport
): string {
  const status = report.ok
    ? report.hasWarnings
      ? "WARN (compatible, warnings present)"
      : "PASS (matches contract)"
    : "FAIL (breaking schema drift detected)"

  const lines = [
    `## Notion Schema Check: ${status}`,
    "",
    `- **Checked at:** \`${report.checkedAt}\``,
    `- **Notion API version:** \`${report.apiVersion}\``,
    `- **Findings:** ${report.breakingCount} breaking, ${report.warningCount} warning, ${report.infoCount} unmapped/info`,
    "",
    "| Data source | Status | Mapped fields | Unmapped fields |",
    "| --- | --- | ---: | ---: |",
  ]

  for (const source of report.sources) {
    const badge = source.ok ? "PASS" : "FAIL"
    lines.push(
      `| ${source.label} (\`${source.sourceId}\`) | ${badge} | ${source.mappedCount} | ${source.unmappedCount} |`
    )
  }

  const actionable = report.sources.flatMap((source) =>
    source.findings
      .filter((finding) => finding.severity !== "info")
      .map((finding) => ({ source: source.label, finding }))
  )

  if (actionable.length > 0) {
    lines.push("", "### Actionable Findings", "")
    for (const { source, finding } of actionable) {
      lines.push(
        `- **[${finding.severity.toUpperCase()}]** \`${source}\` (\`${finding.code}\`): ${finding.message}`
      )
    }
  }

  const infoItems = report.sources.flatMap((source) =>
    source.findings
      .filter((finding) => finding.severity === "info")
      .map((finding) => ({ source: source.label, finding }))
  )

  if (infoItems.length > 0) {
    lines.push("", "### Unmapped Properties (Informational)", "")
    for (const { source, finding } of infoItems) {
      lines.push(`- \`${source}\`: ${finding.message}`)
    }
  }

  lines.push(
    "",
    "### How to Resolve Breaking Drift",
    "",
    "1. Confirm with Notion editors whether the column deletion/type change was intentional.",
    "2. If accidental, restore the column in Notion or revert its property type.",
    "3. If intentional, update `packages/notion/src/contract.ts`, `packages/notion/src/sync.ts`, and `packages/db/prisma/schema.prisma` (with a migration) in a PR, then verify against staging before merging to `main`."
  )

  return lines.join("\n")
}

export function formatSchemaReportText(
  report: NotionSchemaCheckReport
): string {
  const lines = [
    `Notion schema check (${report.checkedAt}, API ${report.apiVersion}): ${
      report.ok ? "OK" : "BREAKING DRIFT"
    }`,
    `Totals: ${report.breakingCount} breaking, ${report.warningCount} warnings, ${report.infoCount} info`,
  ]

  for (const source of report.sources) {
    lines.push(
      `\n[${source.ok ? "OK" : "FAIL"}] ${source.label} (${source.sourceId}) — ${source.mappedCount} mapped, ${source.unmappedCount} unmapped`
    )
    for (const finding of source.findings) {
      lines.push(
        `  - [${finding.severity.toUpperCase()}] ${finding.code}: ${finding.message}`
      )
    }
  }

  return lines.join("\n")
}
