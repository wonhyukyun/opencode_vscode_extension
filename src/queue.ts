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

/** Subagent calls that are still running. */
export function runningSubagents(messages: readonly MessageWithParts[]): number {
  let count = 0
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || typeof part.tool !== "string" || !SUBAGENT_TOOLS.has(part.tool)) continue
      const status = (part.state as { status?: string } | undefined)?.status
      if (status === "running" || status === "pending") count++
    }
  }
  return count
}
