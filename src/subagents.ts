import type { OpenCodeEvent } from "./types"

const SUBAGENT_TOOL = "subagent"

/**
 * Ambient instructions for the engine: when to delegate, and how to order dependent tasks. The
 * engine runs every subagent in the background, so the model has to follow these on its own.
 */
export const SUBAGENT_INSTRUCTIONS = `# Delegating to subagents

When to delegate:

- When the user asks for subagents, delegation, or parallel work, call the subagent tool for that
  work. Do not do it yourself instead.
- Without being asked, prefer subagents whenever the request splits into two or more tasks that do
  not depend on each other: one subagent per task. Do a single small step yourself.
- A subagent runs only if you call the subagent tool. Never say that subagents are running, or
  that work is going on in parallel, unless you made those tool calls in this response.

How to delegate with the subagent tool:

- A subagent runs on its own in a separate session. The call returns at once and the result is
  delivered to you later as a message. Do not wait, sleep, or poll for it.
- Independent tasks: launch their subagents together, in the same response.
- Dependent tasks: when a task needs the result of another one (its output, a file it creates or
  changes, or a decision it makes), still delegate them, but one at a time. Launch the first, end
  your response, and launch the next only after the result of the first has arrived. Give the next
  subagent what it needs from that result.
- When you cannot tell whether two tasks are independent, treat them as dependent.
`

/**
 * Adds `file` to the `instructions` of an OPENCODE_CONFIG_CONTENT value. The engine merges the
 * list with the instructions of the user's own config files. Content that is not a JSON object is
 * returned unchanged, as the engine would reject it either way.
 */
export function withInstructions(content: string | undefined, file: string): string | undefined {
  // The engine globs instruction sources, and a backslash is an escape in a glob.
  const source = file.replaceAll("\\", "/")
  let base: Record<string, unknown> = {}
  if (content?.trim()) {
    try {
      const parsed: unknown = JSON.parse(content)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return content
      base = parsed as Record<string, unknown>
    } catch {
      return content
    }
  }
  const existing = Array.isArray(base.instructions) ? base.instructions.filter((item): item is string => typeof item === "string") : []
  return JSON.stringify({ ...base, instructions: existing.includes(source) ? existing : [...existing, source] })
}

/**
 * Tracks which sessions are running, so a subagent that was moved to the background still counts
 * as active: its tool call returns at once, and only its child session tells when the work ends.
 * A child that takes up a follow-up later counts again while it works.
 */
export class BusySessions {
  private readonly busy = new Set<string>()

  ids(): string[] {
    return [...this.busy]
  }

  /** Replaces the set with the sessions the engine reports as running. */
  seed(sessionIDs: Iterable<string>): void {
    this.busy.clear()
    for (const id of sessionIDs) this.busy.add(id)
  }

  /** Applies `event` and reports whether the set changed. */
  apply(event: OpenCodeEvent): boolean {
    const sessionID = event.properties.sessionID
    if (event.type === "session.status" && typeof sessionID === "string") {
      return event.properties.status?.type === "idle" ? this.busy.delete(sessionID) : this.add(sessionID)
    }
    if ((event.type === "session.error" || event.type === "session.deleted") && typeof sessionID === "string") {
      return this.busy.delete(sessionID)
    }
    if (event.type !== "message.part.updated") return false
    // A child session is announced on its tool call before it reports that it started.
    const part = event.properties.part
    if (part?.type !== "tool" || part.tool !== SUBAGENT_TOOL) return false
    const state = (part.state ?? {}) as { status?: string; metadata?: { sessionID?: unknown; status?: unknown } }
    const child = state.metadata?.sessionID
    if (typeof child !== "string") return false
    const launched = state.status === "running" || (state.status === "completed" && state.metadata?.status === "running")
    return launched ? this.add(child) : false
  }

  private add(sessionID: string): boolean {
    if (this.busy.has(sessionID)) return false
    this.busy.add(sessionID)
    return true
  }
}
