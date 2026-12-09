import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { BusySessions, SUBAGENT_INSTRUCTIONS, withInstructions } from "../src/subagents"
import type { OpenCodeEvent } from "../src/types"

function subagentPart(status: string, extra: { background?: boolean; child?: string; callID?: string } = {}): OpenCodeEvent {
  return {
    type: "message.part.updated",
    properties: {
      sessionID: "parent",
      part: {
        id: "m1:0", sessionID: "parent", messageID: "m1", type: "tool", tool: "subagent", callID: extra.callID ?? "c1",
        state: {
          status,
          input: { agent: "general", prompt: "p", ...(extra.background === undefined ? {} : { background: extra.background }) },
          metadata: extra.child ? { sessionID: extra.child } : {},
        },
      },
    },
  }
}

describe("busy sessions", () => {
  const status = (sessionID: string, type: string): OpenCodeEvent => ({ type: "session.status", properties: { sessionID, status: { type } } })
  const returned = (state: string): OpenCodeEvent => {
    const event = subagentPart("completed", { child: "child" })
    ;(event.properties.part.state as { metadata: Record<string, unknown> }).metadata.status = state
    return event
  }
  it("keeps a background subagent's child session until it goes idle", () => {
    const busy = new BusySessions()
    assert.equal(busy.apply(returned("running")), true)
    assert.equal(busy.apply(status("child", "busy")), false)
    assert.deepEqual(busy.ids(), ["child"])
    assert.equal(busy.apply(status("child", "idle")), true)
    assert.deepEqual(busy.ids(), [])
  })
  it("does not revive a subagent that returned its result", () => {
    assert.equal(new BusySessions().apply(returned("completed")), false)
  })
  it("is replaced by the engine's list and drops failed or deleted sessions", () => {
    const busy = new BusySessions()
    busy.seed(["a", "b"])
    assert.equal(busy.apply({ type: "session.error", properties: { sessionID: "a" } }), true)
    assert.equal(busy.apply({ type: "session.deleted", properties: { sessionID: "b" } }), true)
    assert.deepEqual(busy.ids(), [])
  })
})

describe("subagent instructions", () => {
  it("tells the agent to delegate when asked and whenever tasks are independent", () => {
    assert.match(SUBAGENT_INSTRUCTIONS, /asks for subagents.*call the subagent tool/s)
    assert.match(SUBAGENT_INSTRUCTIONS, /prefer subagents.*do\s+not depend on each other/s)
    assert.match(SUBAGENT_INSTRUCTIONS, /Never say that subagents are running/)
  })
  it("tells the agent not to wait for a subagent and to order dependent tasks", () => {
    assert.doesNotMatch(SUBAGENT_INSTRUCTIONS, /background: true/)
    assert.match(SUBAGENT_INSTRUCTIONS, /Do not wait, sleep, or poll/)
    assert.match(SUBAGENT_INSTRUCTIONS, /Dependent tasks:.*one at a time/s)
  })
  it("creates the config when none is set", () => {
    assert.deepEqual(JSON.parse(withInstructions(undefined, "C:\\data\\rules.md")!), { instructions: ["C:/data/rules.md"] })
  })
  it("keeps the existing config and its instructions", () => {
    const content = JSON.stringify({ agents: { a: {} }, instructions: ["mine.md"] })
    assert.deepEqual(JSON.parse(withInstructions(content, "/data/rules.md")!), { agents: { a: {} }, instructions: ["mine.md", "/data/rules.md"] })
    assert.deepEqual(JSON.parse(withInstructions(withInstructions(content, "/data/rules.md"), "/data/rules.md")!).instructions, ["mine.md", "/data/rules.md"])
  })
  it("leaves content that is not a JSON object alone", () => {
    assert.equal(withInstructions("not json", "/data/rules.md"), "not json")
    assert.equal(withInstructions("[]", "/data/rules.md"), "[]")
  })
})
