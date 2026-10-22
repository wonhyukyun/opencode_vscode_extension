import type {
  V2Agent,
  V2AssistantContent,
  V2FileAttachment,
  V2Form,
  V2FormField,
  V2InboxItem,
  V2McpServer,
  V2Message,
  V2Model,
  V2Project,
  V2PermissionRequest,
  V2Provider,
  V2Session,
  V2Skill,
  V2ToolContent,
  V2ToolState,
} from "./engineTypes"
import type {
  AgentInfo,
  GlobalSessionInfo,
  McpStatus,
  MessagePart,
  MessageWithParts,
  ModelInfo,
  PermissionRequest,
  ProvidersResponse,
  QuestionInfo,
  QuestionRequest,
  SessionInfo,
  SkillInfo,
} from "./types"

/**
 * Converts OpenCode 2 API shapes into the model the webview renders. The webview was written
 * against the 1.x `info` + `parts` messages; keeping that model means the engine change stays at
 * the extension-host boundary.
 */

export function toSessionInfo(session: V2Session): SessionInfo {
  return {
    id: session.id,
    parentID: session.parentID,
    title: session.title ?? "",
    directory: session.location?.directory ?? "",
    model: session.model ? { id: session.model.id, providerID: session.model.providerID, variant: session.model.variant } : undefined,
    time: session.time,
  }
}

/** Joins a session with its project so history can be grouped by repository. */
export function toGlobalSession(session: V2Session, projects: ReadonlyMap<string, V2Project>): GlobalSessionInfo {
  const project = projects.get(session.projectID)
  return {
    ...toSessionInfo(session),
    project: project ? { id: project.id, name: project.name, worktree: project.canonical } : null,
  }
}

/** Part id for the `index`-th content item of an assistant message, stable across reloads. */
export function contentPartID(messageID: string, index: number): string {
  return `${messageID}:${index}`
}

function toolOutput(content: readonly V2ToolContent[] | undefined): string {
  return (content ?? [])
    .map((item) => (item.type === "text" ? item.text : `[${String(item.name ?? item.mime ?? "file")}]`))
    .join("\n")
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

/** Short label for a tool call, shown as the collapsed tool row. */
export function toolTitle(name: string, input: Record<string, unknown> | undefined): string {
  const value = input ?? {}
  switch (name) {
    case "shell":
      return text(value.command) ? `$ ${text(value.command)}` : "shell"
    case "read":
    case "edit":
    case "write":
      return text(value.path) || text(value.filePath) ? `${name} ${text(value.path) || text(value.filePath)}` : name
    case "glob":
    case "grep":
      return text(value.pattern) ? `${name} ${text(value.pattern)}` : name
    case "webfetch":
      return text(value.url) ? `webfetch ${text(value.url)}` : name
    case "subagent":
      return text(value.description) ? `Subagent: ${text(value.description)}` : "Subagent"
    default:
      return name
  }
}

function parseInput(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The 1.x tool part state: pending → running → completed | error, with text output. */
export function toolPartState(name: string, state: V2ToolState): Record<string, unknown> {
  switch (state.status) {
    case "streaming": {
      const input = parseInput(state.input)
      return { status: "pending", input, title: toolTitle(name, input) }
    }
    case "running":
      return { status: "running", input: state.input, metadata: state.metadata ?? {}, title: toolTitle(name, state.input) }
    case "completed":
      return {
        status: "completed",
        input: state.input,
        output: toolOutput(state.content),
        metadata: state.metadata ?? {},
        title: toolTitle(name, state.input),
      }
    case "error":
      return {
        status: "error",
        input: state.input,
        error: state.error?.message ?? "Tool failed",
        output: toolOutput(state.content),
        metadata: state.metadata ?? {},
        title: toolTitle(name, state.input),
      }
  }
}

export function toolPart(sessionID: string, messageID: string, partID: string, callID: string, name: string, state: V2ToolState): MessagePart {
  return { id: partID, sessionID, messageID, type: "tool", tool: name, callID, state: toolPartState(name, state) }
}

function contentPart(sessionID: string, messageID: string, index: number, item: V2AssistantContent): MessagePart {
  const id = contentPartID(messageID, index)
  if (item.type === "tool") return toolPart(sessionID, messageID, id, item.id, item.name, item.state)
  return { id, sessionID, messageID, type: item.type, text: item.text }
}

function fileName(file: V2FileAttachment): string {
  if (file.name) return file.name
  if (file.source.type === "uri") return file.source.uri.split(/[\\/]/).pop() || file.source.uri
  return "Attached file"
}

function fileParts(sessionID: string, messageID: string, files: readonly V2FileAttachment[] | undefined): MessagePart[] {
  return (files ?? []).map((file, index) => ({
    id: `${messageID}:f${index}`,
    sessionID,
    messageID,
    type: "file",
    mime: file.mime,
    filename: fileName(file),
    // Images render inline from a data URL; other files only show their name.
    url: file.mime.startsWith("image/") ? `data:${file.mime};base64,${file.data}` : file.source.type === "uri" ? file.source.uri : "",
  }))
}

export function userMessage(sessionID: string, id: string, created: number, body: string, files?: readonly V2FileAttachment[], queued = false): MessageWithParts {
  const parts: MessagePart[] = body ? [{ id: `${id}:0`, sessionID, messageID: id, type: "text", text: body }] : []
  parts.push(...fileParts(sessionID, id, files))
  return { info: { id, sessionID, role: "user", time: { created }, ...(queued ? { queued: true } : {}) }, parts }
}

/** Engine errors as the 1.x shape (`name` + `data.message`) the webview already describes. */
export function toError(error: { type?: string; message?: string } | undefined): { name: string; data: { message: string } } | undefined {
  return error ? { name: error.type ?? "Error", data: { message: error.message ?? "OpenCode stopped because of an error." } } : undefined
}

export function assistantInfo(sessionID: string, message: Extract<V2Message, { type: "assistant" }>): MessageWithParts["info"] {
  return {
    id: message.id,
    sessionID,
    role: "assistant",
    time: { created: message.time.created, completed: message.time.completed },
    agent: message.agent,
    providerID: message.model?.providerID,
    modelID: message.model?.id,
    variant: message.model?.variant,
    finish: message.finish,
    cost: message.cost,
    tokens: message.tokens,
    error: toError(message.error),
  }
}

/** Converts one stored v2 message, or returns undefined for bookkeeping entries the transcript hides. */
export function toMessageWithParts(sessionID: string, message: V2Message): MessageWithParts | undefined {
  switch (message.type) {
    case "user":
      return userMessage(sessionID, message.id, message.time.created, message.text, message.files)
    case "assistant": {
      const parts = message.content.map((item, index) => contentPart(sessionID, message.id, index, item))
      if (message.retry) parts.push({ id: `${message.id}:retry`, sessionID, messageID: message.id, type: "retry", attempt: message.retry.attempt })
      return { info: assistantInfo(sessionID, message), parts }
    }
    case "compaction":
      return {
        info: { id: message.id, sessionID, role: "assistant", time: { created: message.time.created, completed: message.time.created }, tokens: message.tokens },
        parts: [{ id: `${message.id}:0`, sessionID, messageID: message.id, type: "compaction", status: message.status, error: message.error?.message }],
      }
    case "shell": {
      const input = { command: message.command }
      const state: V2ToolState = message.status === "running"
        ? { status: "running", input }
        : { status: "completed", input, content: [{ type: "text", text: message.output?.output ?? "" }] }
      return {
        info: { id: message.id, sessionID, role: "assistant", time: { created: message.time.created, completed: message.time.completed } },
        parts: [toolPart(sessionID, message.id, `${message.id}:0`, message.id, "shell", state)],
      }
    }
    default:
      return undefined
  }
}

export function inboxMessage(item: V2InboxItem): MessageWithParts | undefined {
  if (item.type !== "user") return undefined
  return userMessage(item.sessionID, item.id, item.time.created, item.payload?.text ?? "", item.payload?.files, true)
}

/**
 * Builds the transcript: stored messages oldest first, then user input still waiting in the inbox.
 * A delivered input becomes a message with the same id, so it is never listed twice.
 */
export function toTranscript(sessionID: string, messages: readonly V2Message[], inbox: readonly V2InboxItem[] = []): MessageWithParts[] {
  const converted = messages
    .map((message) => toMessageWithParts(sessionID, message))
    .filter((message): message is MessageWithParts => Boolean(message))
    .sort((a, b) => a.info.time.created - b.info.time.created)
  const seen = new Set(converted.map((message) => message.info.id))
  for (const item of inbox) {
    const message = inboxMessage(item)
    if (message && !seen.has(message.info.id)) converted.push(message)
  }
  return converted
}

function toModelInfo(model: V2Model): ModelInfo {
  const variants: Record<string, unknown> = {}
  // "default" is the model's own settings, which the picker already offers as "Default effort".
  for (const variant of model.variants ?? []) if (variant.id && variant.id !== "default") variants[variant.id] = variant
  return {
    id: model.id,
    providerID: model.providerID,
    name: model.name,
    variants,
    capabilities: { attachment: (model.capabilities?.input ?? []).includes("image"), toolcall: model.capabilities?.tools !== false },
    limit: model.limit,
  }
}

/** Groups the model catalog by provider, in the shape the model picker reads. */
export function toProviders(providers: readonly V2Provider[], models: readonly V2Model[], fallback?: V2Model | null): ProvidersResponse {
  const names = new Map(providers.map((provider) => [provider.id, provider.name]))
  const grouped = new Map<string, ProvidersResponse["providers"][number]>()
  for (const model of models) {
    if (model.enabled === false || model.status === "deprecated") continue
    let provider = grouped.get(model.providerID)
    if (!provider) {
      provider = { id: model.providerID, name: names.get(model.providerID) ?? model.providerID, models: {} }
      grouped.set(model.providerID, provider)
    }
    provider.models[model.id] = toModelInfo(model)
  }
  return { providers: [...grouped.values()], default: fallback ? { [fallback.providerID]: fallback.id } : {} }
}

export function toAgentInfo(agent: V2Agent): AgentInfo {
  return { name: agent.id, description: agent.description, mode: agent.mode, hidden: agent.hidden, color: agent.color }
}

export function toPermissionRequest(request: V2PermissionRequest): PermissionRequest {
  const metadata: Record<string, unknown> = { ...(request.metadata ?? {}) }
  // The shell action names the command as its resource; the card shows it as a command block.
  if (request.action === "shell" && typeof metadata.command !== "string") metadata.command = request.resources.join("\n")
  if (request.message && typeof metadata.message !== "string") metadata.message = request.message
  return { id: request.id, sessionID: request.sessionID, permission: request.action, patterns: request.resources, metadata }
}

/** Fields the question card can answer; external links and hidden fields are left out. */
export function answerableFields(form: V2Form): V2FormField[] {
  return form.fields.filter((field) => !field.hidden && field.type !== "external")
}

const BOOLEAN_OPTIONS = [
  { label: "Yes", description: "" },
  { label: "No", description: "" },
]

function toQuestion(form: V2Form, field: V2FormField): QuestionInfo {
  if (field.type === "boolean") {
    return { question: field.description ?? field.title ?? field.key, header: field.title ?? form.title, options: BOOLEAN_OPTIONS, custom: false }
  }
  const options = (field.options ?? []).map((option) => ({ label: option.label, description: option.description ?? "" }))
  return {
    question: field.description ?? field.title ?? field.key,
    header: field.title ?? form.title,
    options,
    multiple: field.type === "multiselect",
    // Free text is the only way to answer a field without choices.
    custom: options.length === 0 || field.custom !== false,
  }
}

/** Shows an engine form (the question tool, or an MCP elicitation) with the question card. */
export function formToQuestion(form: V2Form): QuestionRequest {
  return { id: form.id, sessionID: form.sessionID, questions: answerableFields(form).map((field) => toQuestion(form, field)) }
}

/** Turns the card's answers (one list of labels per question) back into the form's answer record. */
export function formAnswer(form: V2Form, answers: readonly string[][]): Record<string, unknown> {
  const answer: Record<string, unknown> = {}
  answerableFields(form).forEach((field, index) => {
    const labels = answers[index] ?? []
    const values = labels.map((label) => field.options?.find((option) => option.label === label)?.value ?? label)
    if (!values.length) return
    switch (field.type) {
      case "multiselect":
        answer[field.key] = values
        break
      case "boolean":
        answer[field.key] = values[0] === "Yes"
        break
      case "number":
      case "integer": {
        const number = Number(values[0])
        if (Number.isFinite(number)) answer[field.key] = field.type === "integer" ? Math.trunc(number) : number
        break
      }
      default:
        answer[field.key] = values[0]
    }
  })
  return answer
}

export function toSkillInfo(skill: V2Skill): SkillInfo {
  return { name: skill.name, description: skill.description, location: skill.path }
}

export function toMcpStatuses(servers: readonly V2McpServer[]): Record<string, McpStatus> {
  return Object.fromEntries(servers.map((server) => [server.name, { status: server.status.status, error: server.status.error }]))
}
