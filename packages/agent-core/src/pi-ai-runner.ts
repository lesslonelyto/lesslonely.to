import type {
  Context as PiContext,
  CredentialStore,
  Message as PiMessage,
  Models,
  ModelThinkingLevel,
  Tool as PiTool,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai"
import { builtinModels } from "@earendil-works/pi-ai/providers/all"
import { CodemodeSandbox } from "@earendil-works/pi-codemode"
import { canUseTool } from "./policy.ts"
import { redactSecrets } from "./redaction.ts"
import type {
  ModelRunner,
  ModelTier,
  ModelTurnRequest,
  ModelTurnResponse,
} from "./types.ts"

export type TierRoute = {
  readonly provider: string
  readonly modelId: string
  readonly reasoning?: ModelThinkingLevel
}

export type PiAiRunnerOptions = {
  readonly models?: Models
  /** Credential store used when `models` is not supplied (e.g. `JsonFileCredentialStore` for OAuth subscriptions). */
  readonly credentials?: CredentialStore
  readonly routes: Readonly<Record<ModelTier, TierRoute>>
  readonly triageRoute?: TierRoute
  readonly maxToolRounds?: number
  /** Enable QuickJS `codemode` tool when >= 2 tools are available in a turn to batch calls and cut token usage (default true). */
  readonly enableCodemode?: boolean
  /** Timeout in ms for a single `codemode` QuickJS script (default 45s). */
  readonly codemodeTimeoutMs?: number
  /** Max nested tool calls per single `codemode` script (default 20). */
  readonly codemodeMaxCalls?: number
  /** Max mutating tool calls per single `codemode` script (default 5). */
  readonly codemodeMaxMutatingCalls?: number
  readonly knownSecrets?: readonly string[]
}

function extractText(
  content: readonly { type: string; text?: string }[]
): string {
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        block.type === "text" && typeof block.text === "string"
    )
    .map((block) => block.text)
    .join("\n")
    .trim()
}

function extractToolCalls(content: readonly { type: string }[]): ToolCall[] {
  return content.filter((block): block is ToolCall => block.type === "toolCall")
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Multi-provider LLM runner backed by `@earendil-works/pi-ai` using `builtinModels()` by default.
 * Call `validateRoutes({ checkAuth: true })` at startup to fail fast on invalid model IDs or missing API keys.
 */
export class PiAiModelRunner implements ModelRunner {
  private readonly models: Models
  private readonly routes: Readonly<Record<ModelTier, TierRoute>>
  private readonly triageRoute: TierRoute
  private readonly maxToolRounds: number
  private readonly enableCodemode: boolean
  private readonly codemodeTimeoutMs: number
  private readonly codemodeMaxCalls: number
  private readonly codemodeMaxMutatingCalls: number
  private readonly knownSecrets: readonly string[]

  constructor(options: PiAiRunnerOptions) {
    this.models =
      options.models ??
      builtinModels(
        options.credentials ? { credentials: options.credentials } : undefined
      )
    this.routes = options.routes
    this.triageRoute = options.triageRoute ?? options.routes.quick
    this.maxToolRounds = options.maxToolRounds ?? 8
    this.enableCodemode = options.enableCodemode !== false
    this.codemodeTimeoutMs = options.codemodeTimeoutMs ?? 45_000
    this.codemodeMaxCalls = options.codemodeMaxCalls ?? 20
    this.codemodeMaxMutatingCalls = options.codemodeMaxMutatingCalls ?? 5
    this.knownSecrets = options.knownSecrets ?? []
  }

  /** Returns the underlying authenticated pi-ai `Models` registry (for sharing with `pi-durable` harnesses). */
  getModels(): Models {
    return this.models
  }

  /** Returns the configured route (`provider`, `modelId`, `reasoning`) for a given tier. */
  getRoute(tier: ModelTier): TierRoute {
    return this.routes[tier]
  }

  /**
   * Verifies every configured tier route exists in the registered `pi-ai` catalog
   * and (optionally) that each referenced provider has valid credentials configured.
   */
  async validateRoutes(
    options: { readonly checkAuth?: boolean } = {}
  ): Promise<void> {
    const entries: Array<[string, TierRoute]> = [
      ["quick", this.routes.quick],
      ["standard", this.routes.standard],
      ["deep", this.routes.deep],
      ["triage", this.triageRoute],
    ]
    const providers = new Set<string>()
    for (const [label, route] of entries) {
      const model = this.models.getModel(route.provider, route.modelId)
      if (!model) {
        const available = this.models
          .getAllModels(route.provider)
          .map((m) => m.id)
          .slice(0, 8)
          .join(", ")
        throw new Error(
          `Invalid ${label} route '${route.provider}/${route.modelId}': model not found in pi-ai catalog.${
            available
              ? ` Available for '${route.provider}': ${available}`
              : ` Provider '${route.provider}' is not registered.`
          }`
        )
      }
      providers.add(route.provider)
    }

    if (options.checkAuth) {
      for (const provider of providers) {
        const auth = await this.models.checkAuth(provider)
        if (!auth) {
          throw new Error(
            `Provider '${provider}' has no configured credentials. Set its API key in the environment.`
          )
        }
      }
    }
  }

  async runTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const route = this.routes[request.tier]
    const model = this.models.getModel(route.provider, route.modelId)
    if (!model) {
      throw new Error(
        `Model not found in pi-ai catalog: ${route.provider}/${route.modelId}`
      )
    }

    const toolMap = new Map<string, (typeof request.tools)[number]>()
    for (const tool of request.tools) {
      if (toolMap.has(tool.name)) {
        throw new Error(`Duplicate tool name in turn: '${tool.name}'.`)
      }
      toolMap.set(tool.name, tool)
    }
    const piTools: PiTool[] = request.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))

    const codemodeEnabledForTurn =
      this.enableCodemode &&
      request.tools.length >= 2 &&
      !toolMap.has("codemode")
    if (codemodeEnabledForTurn) {
      const availableToolNames = request.tools
        .map((t) => `tools.${t.name}(args)`)
        .join(", ")
      piTools.push({
        name: "codemode",
        description:
          `Run a short JavaScript async script inside a QuickJS sandbox to batch, filter, join, or aggregate multiple tool calls in ONE turn (saves tokens). ` +
          `Available functions: ${availableToolNames}. Use \`return value\` or \`console.log(...)\` to return ONLY the compact filtered result.`,
        parameters: {
          type: "object",
          properties: {
            code: {
              type: "string",
              description:
                "Async JavaScript function body (top-level await & return supported). Example: `const [events, hosts] = await Promise.all([tools.search_events({ range: 'weekend' }), tools.list_hosts({})]); return { count: events.length, hosts: hosts.length };`",
            },
          },
          required: ["code"],
        },
      })
    }

    const messages: PiMessage[] = [
      ...request.conversationHistory.map((turn): PiMessage =>
        turn.role === "user"
          ? { role: "user", content: turn.text, timestamp: Date.now() }
          : {
              role: "assistant",
              content: [{ type: "text", text: turn.text }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            }
      ),
      { role: "user", content: request.userMessage, timestamp: Date.now() },
    ]

    const toolCallsMade: string[] = []

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      const piContext: PiContext = {
        systemPrompt: request.systemPrompt,
        messages,
        tools: piTools.length > 0 ? piTools : undefined,
      }
      const assistant = await this.models.completeSimple(model, piContext, {
        reasoning:
          route.reasoning && route.reasoning !== "off"
            ? route.reasoning
            : undefined,
      })

      if (
        assistant.stopReason === "error" ||
        assistant.stopReason === "aborted"
      ) {
        const errMsg =
          assistant.errorMessage ||
          `Model generation ended with stopReason=${assistant.stopReason}`
        throw new Error(redactSecrets(errMsg, this.knownSecrets))
      }

      messages.push(assistant)

      const calls = extractToolCalls(assistant.content)
      if (calls.length === 0) {
        return {
          text: redactSecrets(
            extractText(assistant.content),
            this.knownSecrets
          ),
          toolCallsMade,
        }
      }

      for (const call of calls) {
        let outputText: string
        let isError = false

        if (call.name === "codemode" && codemodeEnabledForTurn) {
          const code =
            isPlainObject(call.arguments) &&
            typeof call.arguments.code === "string"
              ? call.arguments.code
              : ""
          if (!code.trim()) {
            outputText = JSON.stringify({
              error: "codemode requires a non-empty string 'code' argument.",
            })
            isError = true
          } else {
            toolCallsMade.push("codemode")
            const sandbox = new CodemodeSandbox({
              timeoutMs: this.codemodeTimeoutMs,
            })
            let scriptToolCalls = 0
            let scriptMutatingCalls = 0
            try {
              for (const t of request.tools) {
                sandbox.registerTool({
                  name: t.name,
                  description: t.description,
                  execute: async (args) => {
                    if (
                      !canUseTool(
                        t,
                        request.context.person,
                        request.context.channel
                      )
                    ) {
                      throw new Error(
                        `Tool '${t.name}' is not permitted for your role in this channel.`
                      )
                    }
                    scriptToolCalls += 1
                    if (scriptToolCalls > this.codemodeMaxCalls) {
                      throw new Error(
                        `codemode exceeded max tool call limit (${this.codemodeMaxCalls}).`
                      )
                    }
                    if (t.mutating) {
                      scriptMutatingCalls += 1
                      if (scriptMutatingCalls > this.codemodeMaxMutatingCalls) {
                        throw new Error(
                          `codemode exceeded max mutating tool call limit (${this.codemodeMaxMutatingCalls}).`
                        )
                      }
                    }
                    toolCallsMade.push(t.name)
                    const safeArgs = isPlainObject(args) ? args : {}
                    const res = await t.execute(safeArgs, request.context)
                    if (typeof res === "string")
                      return redactSecrets(res, this.knownSecrets)
                    return JSON.parse(
                      redactSecrets(
                        JSON.stringify(res ?? null),
                        this.knownSecrets
                      )
                    )
                  },
                })
              }
              const result = await sandbox.execute(code)
              if (result.ok) {
                const printed = result.output
                  .filter(
                    (item): item is { type: "text"; text: string } =>
                      item.type === "text"
                  )
                  .map((item) => item.text)
                  .join("\n")
                  .trim()
                const payload =
                  result.value !== undefined && printed
                    ? `${printed}\n${typeof result.value === "string" ? result.value : JSON.stringify(result.value)}`
                    : result.value !== undefined
                      ? typeof result.value === "string"
                        ? result.value
                        : JSON.stringify(result.value)
                      : printed || "ok"
                outputText = redactSecrets(payload, this.knownSecrets).slice(
                  0,
                  12_000
                )
              } else {
                outputText = redactSecrets(
                  JSON.stringify({
                    error: `${result.error.kind}: ${result.error.message}`,
                  }),
                  this.knownSecrets
                )
                isError = true
              }
            } catch (error) {
              outputText = redactSecrets(
                JSON.stringify({
                  error: error instanceof Error ? error.message : String(error),
                }),
                this.knownSecrets
              )
              isError = true
            } finally {
              await sandbox.close().catch(() => {})
            }
          }
        } else {
          const tool = toolMap.get(call.name)
          if (
            !tool ||
            !canUseTool(tool, request.context.person, request.context.channel)
          ) {
            outputText = JSON.stringify({
              error: `Tool '${call.name}' is not permitted for your role in this channel.`,
            })
            isError = true
          } else if (
            call.arguments !== undefined &&
            !isPlainObject(call.arguments)
          ) {
            outputText = JSON.stringify({
              error: `Invalid arguments for tool '${call.name}': expected JSON object.`,
            })
            isError = true
          } else {
            toolCallsMade.push(call.name)
            try {
              const result = await tool.execute(
                (call.arguments ?? {}) as Record<string, unknown>,
                request.context
              )
              outputText = redactSecrets(
                typeof result === "string" ? result : JSON.stringify(result),
                this.knownSecrets
              )
            } catch (error) {
              outputText = redactSecrets(
                JSON.stringify({
                  error: error instanceof Error ? error.message : String(error),
                }),
                this.knownSecrets
              )
              isError = true
            }
          }
        }
        const toolMsg: ToolResultMessage = {
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: outputText }],
          isError,
          timestamp: Date.now(),
        }
        messages.push(toolMsg)
      }
    }

    return {
      text: "I hit my tool-call limit for this turn. Please rephrase or break the request into a smaller step.",
      toolCallsMade,
    }
  }

  async classifyAmbient(input: {
    readonly channelName: string
    readonly recentMessages: readonly string[]
    readonly candidateMessage: string
  }): Promise<{
    readonly shouldReply: boolean
    readonly confidence: number
    readonly reason: string
  }> {
    const model = this.models.getModel(
      this.triageRoute.provider,
      this.triageRoute.modelId
    )
    if (!model) {
      return {
        shouldReply: false,
        confidence: 0,
        reason: "triage_model_unavailable",
      }
    }
    const prompt = [
      `Channel: ${input.channelName}`,
      "Recent chat:",
      ...input.recentMessages.map((m) => `- ${m}`),
      `Candidate message: ${input.candidateMessage}`,
      'Return strict JSON only: {"shouldReply": boolean, "confidence": 0..1, "reason": "short string"}.',
      "Reply true ONLY if the user is clearly asking for info/help the bot can answer concisely without interrupting a human-to-human exchange.",
    ].join("\n")

    const assistant = await this.models.completeSimple(model, {
      systemPrompt:
        "You are a conservative ambient chat classifier. Prefer staying silent unless clearly helpful. Output JSON only.",
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    })
    if (
      assistant.stopReason === "error" ||
      assistant.stopReason === "aborted"
    ) {
      return {
        shouldReply: false,
        confidence: 0,
        reason: `triage_error:${assistant.stopReason}`,
      }
    }
    const raw = extractText(assistant.content)
    const jsonMatch = /\{[\s\S]*\}/.exec(raw)
    if (!jsonMatch)
      return { shouldReply: false, confidence: 0, reason: "unparseable_triage" }
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        shouldReply?: unknown
        confidence?: unknown
        reason?: unknown
      }
      return {
        shouldReply: parsed.shouldReply === true,
        confidence:
          typeof parsed.confidence === "number"
            ? Math.max(0, Math.min(1, parsed.confidence))
            : 0,
        reason:
          typeof parsed.reason === "string" ? parsed.reason : "classified",
      }
    } catch {
      return {
        shouldReply: false,
        confidence: 0,
        reason: "invalid_triage_json",
      }
    }
  }
}
