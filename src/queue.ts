import type { MessageWithParts } from "./types"

/**
 * User messages the engine has admitted but not delivered to the agent yet. The engine keeps them
 * in the session inbox until the current step ends; they leave it as soon as the agent reads them.
 */
export function queuedMessageIDs(messages: readonly MessageWithParts[]): Set<string> {
  const queued = new Set<string>()
  for (const message of messages) if (message.info.role === "user" && message.info.queued) queued.add(message.info.id)
  return queued
}

/** Tool names that delegate to a subagent: `subagent` in OpenCode 2, `task` in transcripts from 1.x. */
const SUBAGENT_TOOLS = new Set(["subagent", "task"])

/**
 * Subagents that are still working: calls the agent is waiting on, and calls that already returned
 * because the subagent runs in the background, for as long as its child session is in
 * `busySessions`.
 */
export function runningSubagents(messages: readonly MessageWithParts[], busySessions: ReadonlySet<string> = new Set()): number {
  const running = new Set<string>()
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || typeof part.tool !== "string" || !SUBAGENT_TOOLS.has(part.tool)) continue
      const state = part.state as { status?: string; metadata?: { sessionID?: unknown } } | undefined
      const child = typeof state?.metadata?.sessionID === "string" ? state.metadata.sessionID : undefined
      const waiting = state?.status === "running" || state?.status === "pending"
      // A continued subagent has several calls for one child session; it is still one subagent.
      if (waiting || (child && busySessions.has(child))) running.add(child ?? part.id)
    }
  }
  return running.size
}
