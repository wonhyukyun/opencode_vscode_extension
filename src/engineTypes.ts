/**
 * Wire shapes of the OpenCode 2 HTTP API, limited to the fields the extension reads. The engine
 * publishes the full contract at GET /openapi.json; anything not listed here is passed through
 * untouched or ignored.
 */

export interface V2ModelRef {
  id: string
  providerID: string
  variant?: string
}

export interface V2Usage {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

export interface V2Error {
  type: string
  message: string
  status?: number
  retryAfterMs?: number
}

export interface V2Session {
  id: string
  parentID?: string
  projectID: string
  agent?: string
  model?: V2ModelRef
  title?: string
  time: { created: number; updated: number; archived?: number }
  location: { directory: string }
  permissions?: { action: string; resource: string; effect: string }[]
}

export interface V2Project {
  id: string
  canonical: string
  name?: string
}

export interface V2FileAttachment {
  data: string
  mime: string
  source: { type: "inline" } | { type: "uri"; uri: string }
  name?: string
  description?: string
}

export type V2ToolContent = { type: "text"; text: string } | { type: "file"; mime?: string; uri?: string; name?: string; [key: string]: unknown }

export type V2ToolState =
  | { status: "streaming"; input: string }
  | { status: "running"; input: Record<string, unknown>; metadata?: Record<string, unknown> }
  | { status: "completed"; input: Record<string, unknown>; content: V2ToolContent[]; metadata?: Record<string, unknown> }
  | { status: "error"; input: Record<string, unknown>; error: V2Error; content?: V2ToolContent[]; metadata?: Record<string, unknown> }

export type V2AssistantContent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; id: string; name: string; state: V2ToolState; time?: { created: number; completed?: number } }

interface V2MessageBase {
  id: string
  time: { created: number; completed?: number }
  metadata?: Record<string, unknown>
}

export type V2Message =
  | (V2MessageBase & { type: "user"; text: string; files?: V2FileAttachment[] })
  | (V2MessageBase & {
      type: "assistant"
      agent: string
      model: V2ModelRef
      content: V2AssistantContent[]
      finish?: string
      cost?: number
      tokens?: V2Usage
      error?: V2Error
      retry?: { attempt: number; at: number; error: V2Error }
    })
  | (V2MessageBase & { type: "compaction"; status: "running" | "completed" | "failed"; summary?: string; error?: V2Error; tokens?: V2Usage })
  | (V2MessageBase & { type: "shell"; command: string; status: string; output?: { output: string } })
  | (V2MessageBase & { type: "synthetic" | "system" | "skill" | "idle" | "agent-switched" | "model-switched" | "location-switched"; [key: string]: unknown })

/** A pending input in a session's inbox: admitted, not yet delivered to the agent. */
export interface V2InboxItem {
  id: string
  sessionID: string
  time: { created: number }
  type: "user" | "synthetic" | "compaction" | "move"
  payload?: { text?: string; files?: V2FileAttachment[] }
  delivery: "steer" | "queue"
}

export interface V2Model {
  id: string
  modelID: string
  providerID: string
  name: string
  capabilities: { tools: boolean; input: string[]; output: string[] }
  variants: { id: string; [key: string]: unknown }[]
  enabled?: boolean
  status?: string
  limit: { context: number; input?: number; output: number }
}

export interface V2Provider {
  id: string
  name: string
}

export interface V2Agent {
  id: string
  name: string
  description?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
  color?: string
}

export interface V2PermissionRequest {
  id: string
  sessionID: string
  action: string
  resources: string[]
  save?: string[]
  metadata?: Record<string, unknown>
  message?: string
}

export interface V2FormOption {
  value: string
  label: string
  description?: string
}

export interface V2FormField {
  key: string
  type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external"
  title?: string
  description?: string
  required?: boolean
  hidden?: boolean
  options?: V2FormOption[]
  custom?: boolean
  url?: string
}

export interface V2Form {
  id: string
  sessionID: string
  title: string
  metadata?: Record<string, unknown>
  fields: V2FormField[]
}

export interface V2Skill {
  id: string
  name: string
  description?: string
  path: string
}

export interface V2McpServer {
  name: string
  status: { status: string; error?: string }
}

/** One frame of `GET /api/event`. */
export interface V2Event {
  id?: string
  created?: number
  type: string
  data: Record<string, any>
}
