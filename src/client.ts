import type {
  V2Agent,
  V2Event,
  V2Form,
  V2InboxItem,
  V2McpServer,
  V2Message,
  V2Model,
  V2PermissionRequest,
  V2Project,
  V2Provider,
  V2Session,
  V2Skill,
} from "./engineTypes"
import {
  formAnswer,
  formToQuestion,
  toAgentInfo,
  toGlobalSession,
  toMcpStatuses,
  toPermissionRequest,
  toProviders,
  toSessionInfo,
  toSkillInfo,
  toTranscript,
} from "./v2Adapter"
import { V2EventTranslator } from "./v2Events"
import type {
  AgentInfo,
  PermissionRule,
  CommandInfo,
  GlobalSessionInfo,
  McpStatus,
  SkillInfo,
  MessageWithParts,
  OpenCodeEvent,
  PermissionRequest,
  PromptPart,
  ProvidersResponse,
  QuestionRequest,
  SelectedModel,
  SessionInfo,
} from "./types"

/** Body of a v2 prompt or command: plain text plus attachments as URIs. */
export interface PromptInput {
  text: string
  files: { uri: string; name?: string }[]
}

/** Splits the composer's parts into v2 prompt text and attachments. */
export function toPromptInput(parts: readonly PromptPart[]): PromptInput {
  const texts: string[] = []
  const files: PromptInput["files"] = []
  for (const part of parts) {
    if (part.type === "text") texts.push(part.text)
    else files.push({ uri: part.url, name: part.filename })
  }
  return { text: texts.join("\n\n"), files }
}

const WARMUP_DELAYS_MS = [150, 300, 600, 1200, 2400]
const WARMUP_WINDOW_MS = 30_000
const UNAVAILABLE_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 3000, 4000]

/**
 * Reads a catalog that is never legitimately empty (agents, models). Right after start the engine
 * answers before its catalogs have loaded, so an empty list is retried briefly; `catalog.updated`
 * events cover anything that loads later still.
 */
export async function warm<T>(read: () => Promise<T[]>, delays: readonly number[] = WARMUP_DELAYS_MS): Promise<T[]> {
  let result = await read()
  for (const delay of delays) {
    if (result.length) return result
    await new Promise((resolve) => setTimeout(resolve, delay))
    result = await read()
  }
  return result
}

function sameModel(selected: SelectedModel, current: V2Session["model"]): boolean {
  return Boolean(current)
    && current!.providerID === selected.providerID
    && current!.id === selected.modelID
    && (current!.variant ?? "default") === (selected.variant ?? "default")
}

/**
 * Client for the OpenCode 2 HTTP API (`/api/*`). Results come back in the extension's internal
 * shapes (see v2Adapter), and the event stream is translated to the events the webview applies.
 */
export class OpenCodeClient {
  private readonly translator = new V2EventTranslator()
  /** Model and agent each session last ran with, so a prompt only switches when the picker changed. */
  private readonly selections = new Map<string, { model?: V2Session["model"]; agent?: string }>()
  private projectID: Promise<string | undefined> | undefined
  private readonly startedAt = Date.now()

  constructor(
    private readonly baseUrl: string,
    private readonly directory: string,
    private readonly authorization?: string,
  ) {}

  /** Root sessions of the workspace project. */
  async listSessions(limit = 50): Promise<SessionInfo[]> {
    const params = new URLSearchParams({ parentID: "null", limit: String(limit) })
    const project = await this.workspaceProject()
    // Outside a repository every directory shares the "global" project, so filter by folder.
    if (project && project !== "global") params.set("project", project)
    else params.set("directory", this.directory)
    const sessions = await this.data<V2Session[]>(`/api/session?${params}`)
    return sessions.map(toSessionInfo)
  }

  /** Lists root sessions across every project so history can be grouped by repository. */
  async listGlobalSessions(limit = 50): Promise<GlobalSessionInfo[]> {
    const [sessions, projects] = await Promise.all([
      this.data<V2Session[]>(`/api/session?parentID=null&limit=${limit}`),
      this.request<V2Project[] | { data: V2Project[] }>("/api/project").catch((): V2Project[] => []),
    ])
    const list = Array.isArray(projects) ? projects : projects.data ?? []
    const byID = new Map(list.map((project) => [project.id, project]))
    return sessions.map((session) => toGlobalSession(session, byID))
  }

  /** Skills the engine has loaded for this workspace, including built-ins. */
  async listSkills(): Promise<SkillInfo[]> {
    return (await this.data<V2Skill[]>(this.located("/api/skill"))).map(toSkillInfo)
  }

  /** Status of every configured MCP server, keyed by server name. */
  async mcpStatus(): Promise<Record<string, McpStatus>> {
    return toMcpStatuses(await this.data<V2McpServer[]>(this.located("/api/mcp")))
  }

  async createSession(): Promise<SessionInfo> {
    const session = await this.data<V2Session>("/api/session", {
      method: "POST",
      body: JSON.stringify({ location: { directory: this.directory } }),
    })
    this.selections.set(session.id, { model: session.model, agent: session.agent })
    return toSessionInfo(session)
  }

  async getSession(sessionID: string): Promise<SessionInfo> {
    return toSessionInfo(await this.data<V2Session>(`/api/session/${encodeURIComponent(sessionID)}`))
  }

  updateSessionPermission(sessionID: string, permissions: PermissionRule[]): Promise<boolean> {
    return this.request(`/api/session/${encodeURIComponent(sessionID)}`, {
      method: "PATCH",
      body: JSON.stringify({ permissions }),
    })
  }

  async deleteSession(sessionID: string): Promise<boolean> {
    await this.request(`/api/session/${encodeURIComponent(sessionID)}`, { method: "DELETE" })
    this.selections.delete(sessionID)
    return true
  }

  /** The latest `limit` messages, oldest first, followed by input still waiting in the inbox. */
  async getMessages(sessionID: string, limit = 200): Promise<MessageWithParts[]> {
    const id = encodeURIComponent(sessionID)
    const [messages, inbox] = await Promise.all([
      this.data<V2Message[]>(`/api/session/${id}/message?limit=${limit}&order=desc`),
      this.data<V2InboxItem[]>(`/api/session/${id}/inbox`).catch((): V2InboxItem[] => []),
    ])
    const transcript = toTranscript(sessionID, messages, inbox)
    this.translator.seed(sessionID, transcript)
    return transcript
  }

  async sendPrompt(sessionID: string, parts: PromptPart[], model?: SelectedModel): Promise<void> {
    await this.applySelection(sessionID, model)
    await this.request(`/api/session/${encodeURIComponent(sessionID)}/prompt`, {
      method: "POST",
      body: JSON.stringify(toPromptInput(parts)),
    })
  }

  async sendCommand(sessionID: string, command: string, args: string, model?: SelectedModel): Promise<void> {
    await this.applySelection(sessionID, model)
    await this.request(`/api/session/${encodeURIComponent(sessionID)}/command`, {
      method: "POST",
      body: JSON.stringify({ name: command, text: args }),
    })
  }

  /**
   * Moves the session's blocking tool calls (a foreground subagent, a long shell command) to the
   * background, so input waiting in the inbox reaches the agent now. The work keeps running and
   * reports back when it finishes.
   */
  background(sessionID: string): Promise<boolean> {
    return this.request(`/api/session/${encodeURIComponent(sessionID)}/background`, { method: "POST" })
  }

  /** Subagent calls the session is still waiting on, from the event stream. */
  runningSubagents(sessionID: string): number {
    return this.translator.runningSubagents(sessionID)
  }

  async agents(): Promise<AgentInfo[]> {
    return (await this.warm(() => this.data<V2Agent[]>(this.located("/api/agent")))).map(toAgentInfo)
  }

  commands(): Promise<CommandInfo[]> {
    return this.warm(() => this.data<CommandInfo[]>(this.located("/api/command")))
  }

  async findFiles(query: string, limit = 20): Promise<string[]> {
    const params = new URLSearchParams({ query, type: "file", limit: String(limit) })
    const found = await this.data<{ path: string; type: string }[]>(this.located(`/api/fs/find?${params}`))
    return found.map((entry) => entry.path.replace(/\\/g, "/"))
  }

  async abort(sessionID: string): Promise<boolean> {
    const result = await this.request<{ interrupted?: boolean }>(`/api/session/${encodeURIComponent(sessionID)}/interrupt`, { method: "POST" })
    return result.interrupted ?? true
  }

  async providers(): Promise<ProvidersResponse> {
    const [providers, models, fallback] = await Promise.all([
      this.data<V2Provider[]>(this.located("/api/provider")).catch((): V2Provider[] => []),
      this.warm(() => this.data<V2Model[]>(this.located("/api/model"))),
      this.data<V2Model | null>(this.located("/api/model/default")).catch(() => null),
    ])
    return toProviders(providers, models, fallback)
  }

  async permissions(): Promise<PermissionRequest[]> {
    const requests = await this.data<V2PermissionRequest[]>(this.located("/api/permission/request"))
    for (const request of requests) this.translator.rememberPermission(request.id, request.sessionID)
    return requests.map(toPermissionRequest)
  }

  async replyPermission(requestID: string, reply: "once" | "always" | "reject"): Promise<boolean> {
    let sessionID = this.translator.permissionSession(requestID)
    if (!sessionID) {
      await this.permissions()
      sessionID = this.translator.permissionSession(requestID)
    }
    if (!sessionID) throw new Error("This permission request is no longer pending.")
    await this.request(`/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`, {
      method: "POST",
      body: JSON.stringify({ decision: reply }),
    })
    return true
  }

  /** Pending forms (question tool calls and MCP elicitations), shown as questions. */
  async questions(): Promise<QuestionRequest[]> {
    const forms = await this.data<V2Form[]>(this.located("/api/form"))
    for (const form of forms) this.translator.rememberForm(form)
    return forms.map(formToQuestion)
  }

  /** Busy sessions; v2 lists only sessions that are running. */
  async sessionStatuses(): Promise<Record<string, { type: string }>> {
    const active = await this.data<Record<string, { type: string }>>("/api/session/active")
    return Object.fromEntries(Object.keys(active ?? {}).map((id) => [id, { type: "busy" }]))
  }

  async replyQuestion(requestID: string, answers: string[][]): Promise<boolean> {
    const form = await this.pendingForm(requestID)
    await this.request(`/api/session/${encodeURIComponent(form.sessionID)}/form/${encodeURIComponent(form.id)}/reply`, {
      method: "POST",
      body: JSON.stringify({ answer: formAnswer(form, answers) }),
    })
    return true
  }

  async rejectQuestion(requestID: string): Promise<boolean> {
    const form = await this.pendingForm(requestID)
    await this.request(`/api/session/${encodeURIComponent(form.sessionID)}/form/${encodeURIComponent(form.id)}`, { method: "DELETE" })
    return true
  }

  async subscribe(onEvent: (event: OpenCodeEvent) => void, signal: AbortSignal, onConnected?: () => Promise<void>): Promise<void> {
    while (!signal.aborted) {
      try {
        const response = await fetch(`${this.baseUrl}/api/event`, {
          headers: this.headers({ Accept: "text/event-stream" }),
          signal,
        })
        if (!response.ok || !response.body) throw new Error(`Event stream failed with HTTP ${response.status}`)
        try {
          await onConnected?.()
          onEvent({ type: "client.connected", properties: {} })
          await parseEventStream(response.body, (event) => {
            for (const translated of this.translator.translate(event)) onEvent(translated)
          }, signal)
        } finally {
          await response.body.cancel().catch(() => {})
        }
      } catch (error) {
        if (signal.aborted) return
      }
      if (signal.aborted) return
      onEvent({ type: "client.disconnected", properties: {} })
      await new Promise<void>((resolve) => {
        const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve() }
        const timer = setTimeout(finish, 750)
        signal.addEventListener("abort", finish, { once: true })
        if (signal.aborted) finish()
      })
    }
  }

  /**
   * v2 prompts carry no model or agent: the session keeps its own and is switched explicitly. Each
   * switch adds a history entry, so it is only sent when the picker differs from the last run.
   */
  private async applySelection(sessionID: string, selected?: SelectedModel): Promise<void> {
    if (!selected) return
    const id = encodeURIComponent(sessionID)
    let current = this.selections.get(sessionID)
    if (!current) {
      const session = await this.data<V2Session>(`/api/session/${id}`)
      current = { model: session.model, agent: session.agent }
      this.selections.set(sessionID, current)
    }
    if (selected.agent && selected.agent !== current.agent) {
      await this.request(`/api/session/${id}/agent`, { method: "POST", body: JSON.stringify({ agent: selected.agent }) })
      // An agent with its own model may change the session's model, so compare against the result.
      const session = await this.data<V2Session>(`/api/session/${id}`)
      current.agent = selected.agent
      current.model = session.model
    }
    if (!sameModel(selected, current.model)) {
      const model = { id: selected.modelID, providerID: selected.providerID, ...(selected.variant ? { variant: selected.variant } : {}) }
      await this.request(`/api/session/${id}/model`, { method: "POST", body: JSON.stringify({ model }) })
      current.model = model
    }
  }

  /** Only right after start can an empty catalog mean "not loaded yet"; later it is the real answer. */
  private warm<T>(read: () => Promise<T[]>): Promise<T[]> {
    return Date.now() - this.startedAt < WARMUP_WINDOW_MS ? warm(read) : read()
  }

  private async pendingForm(formID: string): Promise<V2Form> {
    let form = this.translator.form(formID)
    if (!form) {
      await this.questions()
      form = this.translator.form(formID)
    }
    if (!form) throw new Error("This question is no longer pending.")
    return form
  }

  /** The engine project of the workspace folder; sessions are listed per project. */
  private workspaceProject(): Promise<string | undefined> {
    this.projectID ??= this.request<{ project?: { id?: string } }>(this.located("/api/location"))
      .then((location) => location.project?.id)
      .catch(() => {
        this.projectID = undefined
        return undefined
      })
    return this.projectID
  }

  /** Scopes a catalog route to the workspace folder (`location[directory]`, a deep-object query). */
  private located(path: string): string {
    return `${path}${path.includes("?") ? "&" : "?"}location%5Bdirectory%5D=${encodeURIComponent(this.directory)}`
  }

  /** Requests a route that answers `{ data }` and returns the data. */
  private async data<T>(path: string, init: RequestInit = {}): Promise<T> {
    const body = await this.request<{ data: T }>(path, init)
    return body.data
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = init.method ?? "GET"
    let response: Response
    let text: string
    for (let attempt = 0; ; attempt++) {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: this.headers(init.headers),
        signal: AbortSignal.timeout(60_000),
      })
      text = await response.text()
      // Until a folder's plugins have activated the engine answers its routes with 503. Reads are
      // safe to repeat, so wait for activation instead of failing startup.
      const delay = UNAVAILABLE_RETRY_DELAYS_MS[attempt]
      if (response.status !== 503 || method !== "GET" || delay === undefined) break
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
    if (!response.ok) {
      let detail = text
      try {
        const parsed = JSON.parse(text) as { message?: string; data?: { message?: string }; error?: { message?: string } }
        detail = parsed.data?.message ?? parsed.error?.message ?? parsed.message ?? text
      } catch {}
      // Name the request: engine faults otherwise read as if VS Code itself had failed.
      const route = `${method} ${path.split("?")[0]} → HTTP ${response.status}`
      throw new Error(detail ? `OpenCode engine error: ${detail} (${route})` : `OpenCode API returned ${route}`)
    }
    if (!text) return true as T
    return JSON.parse(text) as T
  }

  private headers(extra?: HeadersInit): Headers {
    const headers = new Headers(extra)
    if (this.authorization) headers.set("Authorization", this.authorization)
    if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json")
    return headers
  }
}

/** Parses an SSE body into v2 event frames; comments (heartbeats) and malformed frames are skipped. */
export async function parseEventStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: V2Event) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n")
      let boundary: number
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
        if (!data || data === "[DONE]") continue
        try {
          const parsed = JSON.parse(data) as V2Event
          if (typeof parsed?.type === "string") onEvent({ ...parsed, data: parsed.data ?? {} })
        } catch {}
      }
    }
  } finally {
    reader.releaseLock()
  }
}
