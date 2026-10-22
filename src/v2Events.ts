import type { V2Event, V2Form, V2ToolState } from "./engineTypes"
import { contentPartID, formToQuestion, toError, toPermissionRequest, toolPart, userMessage } from "./v2Adapter"
import type { MessagePart, MessageWithParts, OpenCodeEvent } from "./types"

interface AssistantState {
  info: MessageWithParts["info"]
  /** Content items in arrival order; a part's index is its position in the stored message. */
  parts: MessagePart[]
  tools: Map<string, number>
  lastText?: number
  lastReasoning?: number
}

const SUBAGENT_TOOL = "subagent"

function event(type: string, properties: Record<string, unknown>): OpenCodeEvent {
  return { type, properties }
}

/**
 * Translates the OpenCode 2 event stream into the 1.x-style events the webview reducer applies:
 * `message.updated`, `message.part.updated`, `message.part.delta`, `session.status`, and the
 * permission and question events. v2 streams an assistant reply as step, text, reasoning and tool
 * events keyed by message and position, so the translator keeps each open reply's parts to emit
 * whole parts the way the reducer expects.
 */
export class V2EventTranslator {
  private readonly assistants = new Map<string, AssistantState>()
  private readonly queued = new Map<string, MessageWithParts>()
  private readonly forms = new Map<string, V2Form>()
  private readonly permissionSessions = new Map<string, string>()
  /** Running subagent calls per session, as `messageID:callID`. */
  private readonly subagents = new Map<string, Set<string>>()

  /** Starts tracking a loaded transcript so live events continue its replies instead of duplicating parts. */
  seed(sessionID: string, messages: readonly MessageWithParts[]): void {
    const running = new Set<string>()
    for (const message of messages) {
      if (message.info.role === "user") {
        // Input still in the inbox: its delivery or cancellation must clear the Queued badge.
        if (message.info.queued) this.queued.set(message.info.id, message)
        continue
      }
      if (message.info.role !== "assistant") continue
      const parts = message.parts.filter((part) => part.type !== "retry")
      const state: AssistantState = { info: { ...message.info }, parts: parts.map((part) => ({ ...part })), tools: new Map() }
      parts.forEach((part, index) => {
        // A reply loaded mid-stream keeps streaming into its last text and reasoning items.
        if (part.type === "text") state.lastText = index
        if (part.type === "reasoning") state.lastReasoning = index
        if (part.type !== "tool" || typeof part.callID !== "string") return
        state.tools.set(part.callID, index)
        const status = (part.state as { status?: string } | undefined)?.status
        if (part.tool === SUBAGENT_TOOL && (status === "running" || status === "pending")) running.add(`${message.info.id}:${part.callID}`)
      })
      this.assistants.set(message.info.id, state)
    }
    this.subagents.set(sessionID, running)
  }

  /** Foreground or background subagent calls still running in `sessionID`. */
  runningSubagents(sessionID: string): number {
    return this.subagents.get(sessionID)?.size ?? 0
  }

  form(formID: string): V2Form | undefined {
    return this.forms.get(formID)
  }

  rememberForm(form: V2Form): void {
    this.forms.set(form.id, form)
  }

  permissionSession(requestID: string): string | undefined {
    return this.permissionSessions.get(requestID)
  }

  rememberPermission(requestID: string, sessionID: string): void {
    this.permissionSessions.set(requestID, sessionID)
  }

  translate(input: V2Event): OpenCodeEvent[] {
    const data = input.data ?? {}
    const sessionID: string | undefined = data.sessionID
    switch (input.type) {
      case "server.connected":
        return [event("server.connected", {})]

      case "session.created":
        return [event("session.created", { sessionID, info: { id: sessionID, parentID: data.parentID, title: data.title ?? "" } })]
      case "session.renamed":
        return [event("session.updated", { sessionID, info: { id: sessionID, title: data.title ?? "" } })]
      case "session.deleted":
        this.subagents.delete(sessionID ?? "")
        return [event("session.deleted", { sessionID, info: { id: sessionID } })]
      case "session.status":
        return [event("session.status", { sessionID, status: data.status })]

      case "session.execution.started":
        return [event("session.status", { sessionID, status: { type: "busy" } })]
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        this.settle()
        return [event("session.status", { sessionID, status: { type: "idle" } })]
      case "session.execution.failed":
        this.settle()
        return [event("session.error", { sessionID, error: toError(data.error) })]

      case "session.inbox.enqueued": {
        const item = data.item as { type?: string; payload?: { text?: string; files?: never[] } } | undefined
        if (item?.type !== "user") return []
        const message = userMessage(sessionID!, data.inboxID, input.created ?? Date.now(), item.payload?.text ?? "", item.payload?.files, true)
        this.queued.set(data.inboxID, message)
        return [event("message.updated", { sessionID, info: message.info }), ...message.parts.map((part) => event("message.part.updated", { sessionID, part }))]
      }
      case "session.inbox.delivered": {
        const message = this.queued.get(data.inboxID)
        if (!message) return []
        this.queued.delete(data.inboxID)
        const { queued: _queued, ...info } = message.info
        return [event("message.updated", { sessionID, info: { ...info, time: { created: input.created ?? info.time.created } } })]
      }
      case "session.inbox.cancelled":
        if (!this.queued.delete(data.inboxID)) return []
        return [event("message.removed", { sessionID, messageID: data.inboxID })]

      case "session.step.started": {
        const id: string = data.assistantMessageID
        const state: AssistantState = {
          info: {
            id,
            sessionID: sessionID!,
            role: "assistant",
            time: { created: data.started ?? input.created ?? Date.now() },
            agent: data.agent,
            providerID: data.model?.providerID,
            modelID: data.model?.id,
            variant: data.model?.variant,
          },
          parts: [],
          tools: new Map(),
        }
        this.assistants.set(id, state)
        return [event("message.updated", { sessionID, info: state.info })]
      }
      case "session.step.ended": {
        const state = this.assistant(sessionID!, data.assistantMessageID, input.created)
        state.info = { ...state.info, time: { ...state.info.time, completed: input.created ?? Date.now() }, finish: data.finish, cost: data.cost, tokens: data.tokens }
        return [event("message.updated", { sessionID, info: state.info }), ...this.dropRetry(state)]
      }
      case "session.step.failed": {
        const state = this.assistant(sessionID!, data.assistantMessageID, input.created)
        state.info = {
          ...state.info,
          time: { ...state.info.time, completed: input.created ?? Date.now() },
          finish: data.finish ?? "error",
          error: toError(data.error),
          ...(data.tokens ? { tokens: data.tokens, cost: data.cost } : {}),
        }
        return [event("message.updated", { sessionID, info: state.info }), ...this.dropRetry(state)]
      }
      case "session.retry.scheduled": {
        const state = this.assistant(sessionID!, data.assistantMessageID, input.created)
        const part: MessagePart = { id: `${state.info.id}:retry`, sessionID: sessionID!, messageID: state.info.id, type: "retry", attempt: data.attempt }
        return [event("message.part.updated", { sessionID, part })]
      }

      case "session.text.started":
      case "session.reasoning.started": {
        const state = this.assistant(sessionID!, data.assistantMessageID, input.created)
        const type = input.type === "session.text.started" ? "text" : "reasoning"
        const index = state.parts.length
        const part: MessagePart = { id: contentPartID(state.info.id, index), sessionID: sessionID!, messageID: state.info.id, type, text: "" }
        state.parts.push(part)
        if (type === "text") state.lastText = index
        else state.lastReasoning = index
        return [event("message.part.updated", { sessionID, part: { ...part } })]
      }
      case "session.text.delta":
      case "session.reasoning.delta": {
        const state = this.assistants.get(data.assistantMessageID)
        const index = input.type === "session.text.delta" ? state?.lastText : state?.lastReasoning
        const part = index === undefined ? undefined : state?.parts[index]
        if (!part || typeof data.delta !== "string") return []
        part.text = `${typeof part.text === "string" ? part.text : ""}${data.delta}`
        return [event("message.part.delta", { sessionID, messageID: part.messageID, partID: part.id, field: "text", delta: data.delta })]
      }
      case "session.text.ended":
      case "session.reasoning.ended": {
        const state = this.assistant(sessionID!, data.assistantMessageID, input.created)
        const isText = input.type === "session.text.ended"
        let index = isText ? state.lastText : state.lastReasoning
        if (index === undefined) {
          index = state.parts.length
          state.parts.push({ id: contentPartID(state.info.id, index), sessionID: sessionID!, messageID: state.info.id, type: isText ? "text" : "reasoning", text: "" })
        }
        const part = state.parts[index]!
        part.text = typeof data.text === "string" ? data.text : part.text
        return [event("message.part.updated", { sessionID, part: { ...part } })]
      }

      case "session.tool.input.started":
        return this.updateTool(sessionID!, input, data.name, { status: "streaming", input: "" })
      case "session.tool.input.ended":
        return this.updateTool(sessionID!, input, undefined, { status: "streaming", input: typeof data.text === "string" ? data.text : "" })
      case "session.tool.called":
        return this.updateTool(sessionID!, input, undefined, { status: "running", input: data.input ?? {}, metadata: {} })
      case "session.tool.progress":
        return this.updateTool(sessionID!, input, undefined, (current) => ({
          status: "running",
          input: current.input,
          metadata: { ...current.metadata, ...(data.metadata ?? {}) },
        }))
      case "session.tool.success":
        return this.updateTool(sessionID!, input, undefined, (current) => ({
          status: "completed",
          input: current.input,
          content: data.content ?? [],
          metadata: { ...current.metadata, ...(data.metadata ?? {}) },
        }))
      case "session.tool.failed":
        return this.updateTool(sessionID!, input, undefined, (current) => ({
          status: "error",
          input: current.input,
          error: data.error ?? { type: "Error", message: "Tool failed" },
          content: data.content,
          metadata: { ...current.metadata, ...(data.metadata ?? {}) },
        }))

      case "session.compaction.ended":
      case "session.compaction.failed":
        return [event("session.compacted", { sessionID })]

      // The engine loads its catalogs in the background, so they can grow after the first read.
      case "agent.updated":
      case "model.updated":
      case "provider.updated":
      case "command.updated":
        return [event("catalog.updated", { kind: input.type.split(".")[0] })]
      case "skill.updated":
      case "mcp.status.changed":
      case "mcp.tools.changed":
        return [event("resources.updated", { kind: input.type.split(".")[0] })]

      case "permission.asked": {
        const request = toPermissionRequest(data as never)
        this.permissionSessions.set(request.id, request.sessionID)
        return [event("permission.asked", request as never)]
      }
      case "permission.replied":
        this.permissionSessions.delete(data.requestID)
        return [event("permission.replied", { sessionID, requestID: data.requestID })]

      case "form.created": {
        const form = data.form as V2Form
        this.forms.set(form.id, form)
        return [event("question.asked", { ...formToQuestion(form) })]
      }
      case "form.replied":
        this.forms.delete(data.id)
        return [event("question.replied", { sessionID, requestID: data.id })]
      case "form.cancelled":
        this.forms.delete(data.id)
        return [event("question.rejected", { sessionID, requestID: data.id })]

      default:
        return []
    }
  }

  /** The reply an event belongs to, created when the stream started after the reply did. */
  private assistant(sessionID: string, messageID: string, created?: number): AssistantState {
    let state = this.assistants.get(messageID)
    if (!state) {
      state = { info: { id: messageID, sessionID, role: "assistant", time: { created: created ?? Date.now() } }, parts: [], tools: new Map() }
      this.assistants.set(messageID, state)
    }
    return state
  }

  private updateTool(
    sessionID: string,
    input: V2Event,
    name: string | undefined,
    next: V2ToolState | ((current: { input: Record<string, unknown>; metadata: Record<string, unknown> }) => V2ToolState),
  ): OpenCodeEvent[] {
    const data = input.data
    const state = this.assistant(sessionID, data.assistantMessageID, input.created)
    const callID: string = data.id
    let index = state.tools.get(callID)
    if (index === undefined) {
      index = state.parts.length
      state.tools.set(callID, index)
      state.parts.push({ id: contentPartID(state.info.id, index), sessionID, messageID: state.info.id, type: "tool", tool: name ?? "tool", callID, state: { status: "pending", input: {} } })
    }
    const existing = state.parts[index]!
    const tool = name ?? (typeof existing.tool === "string" ? existing.tool : "tool")
    const previous = (existing.state ?? {}) as { input?: Record<string, unknown>; metadata?: Record<string, unknown> }
    const resolved = typeof next === "function" ? next({ input: previous.input ?? {}, metadata: previous.metadata ?? {} }) : next
    const part = toolPart(sessionID, state.info.id, existing.id, callID, tool, resolved)
    state.parts[index] = part
    if (tool === SUBAGENT_TOOL) this.trackSubagent(sessionID, `${state.info.id}:${callID}`, resolved.status)
    return [event("message.part.updated", { sessionID, part: { ...part } })]
  }

  private trackSubagent(sessionID: string, key: string, status: V2ToolState["status"]): void {
    let running = this.subagents.get(sessionID)
    if (!running) {
      running = new Set()
      this.subagents.set(sessionID, running)
    }
    if (status === "completed" || status === "error") running.delete(key)
    else running.add(key)
  }

  private dropRetry(state: AssistantState): OpenCodeEvent[] {
    return [event("message.part.removed", { sessionID: state.info.sessionID, messageID: state.info.id, partID: `${state.info.id}:retry` })]
  }

  /**
   * Bounds the reply cache once a run ends. Recent replies stay, because a late event (a tool
   * finishing after its step) must continue the reply rather than start its parts over at 0.
   */
  private settle(): void {
    let excess = this.assistants.size - ASSISTANT_CACHE_LIMIT
    if (excess <= 0) return
    for (const [id, state] of this.assistants) {
      if (excess <= 0) break
      // A reply that is still open (or waits on a backgrounded tool) must keep its indices.
      if (!state.info.time.completed || state.parts.some(isOpenTool)) continue
      this.assistants.delete(id)
      excess--
    }
  }
}

function isOpenTool(part: MessagePart): boolean {
  const status = (part.state as { status?: string } | undefined)?.status
  return part.type === "tool" && (status === "running" || status === "pending")
}

const ASSISTANT_CACHE_LIMIT = 200
