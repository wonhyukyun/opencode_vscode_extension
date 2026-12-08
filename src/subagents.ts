import type { OpenCodeEvent } from "./types"

const SUBAGENT_TOOL = "subagent"

/**
 * Ambient instructions for the engine: delegate in the background, and order dependent tasks. The
 * extension also backgrounds foreground calls itself (see SubagentBackgrounder), so the first rule
 * only saves a round trip; the ordering rules are what the model has to follow on its own.
 */
export const SUBAGENT_INSTRUCTIONS = `# Delegating to subagents

When you delegate work with the subagent tool:

- Pass \`background: true\`. The subagent runs on its own in a separate session and its result is
  delivered to you later as a notification. Do not wait, sleep, or poll for it.
- Independent tasks: launch their subagents together, in the same response.
- Dependent tasks: when a task needs the result of another one (its output, a file it creates or
  changes, or a decision it makes), run them one at a time. Launch the first, end your response,
  and launch the next only after the result of the first has arrived. Give the next subagent what
  it needs from that result.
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
 * Picks out the subagent calls that block their session: a call the model made without
 * `background: true`, once its child session is running. Each call is reported once, so the caller
 * can move it to the background and let the result arrive later.
 */
export class SubagentBackgrounder {
  /** Calls already reported, as `messageID:callID`, until they finish. */
  private readonly reported = new Set<string>()

  /** The session to move to the background for `event`, if it starts a foreground subagent. */
  sessionToBackground(event: OpenCodeEvent): string | undefined {
    if (event.type !== "message.part.updated") return undefined
    const part = event.properties.part
    if (part?.type !== "tool" || part.tool !== SUBAGENT_TOOL || typeof part.callID !== "string") return undefined
    const state = (part.state ?? {}) as { status?: string; input?: { background?: unknown }; metadata?: { sessionID?: unknown } }
    const key = `${part.messageID}:${part.callID}`
    if (state.status === "completed" || state.status === "error") {
      this.reported.delete(key)
      return undefined
    }
    // The engine can only background the call once its child session exists.
    if (state.status !== "running" || typeof state.metadata?.sessionID !== "string") return undefined
    if (state.input?.background === true || this.reported.has(key)) return undefined
    this.reported.add(key)
    return typeof part.sessionID === "string" ? part.sessionID : undefined
  }
}
