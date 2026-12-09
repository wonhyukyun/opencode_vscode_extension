import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { queuedMessageIDs, runningSubagents } from "../src/queue"
import type { MessageWithParts } from "../src/types"

function user(id: string, queued = false): MessageWithParts {
  return { info: { id, sessionID: "s", role: "user", time: { created: 0 }, ...(queued ? { queued: true } : {}) }, parts: [] }
}

function reply(id: string): MessageWithParts {
  return { info: { id, sessionID: "s", role: "assistant", time: { created: 0 } }, parts: [] }
}

function tool(name: string, status: string): MessageWithParts["parts"][number] {
  return { id: `${name}-${status}`, sessionID: "s", messageID: "a1", type: "tool", tool: name, state: { status } }
}

describe("queued messages", () => {
  it("marks input still waiting in the engine inbox", () => {
    const messages = [user("u1"), reply("a1"), user("u2", true), user("u3", true)]
    assert.deepEqual([...queuedMessageIDs(messages)], ["u2", "u3"])
  })
  it("unmarks input once the engine delivers it", () => {
    assert.equal(queuedMessageIDs([user("u1"), reply("a1"), user("u2")]).size, 0)
  })
})

describe("running subagents", () => {
  it("counts subagent calls that are still running, including 1.x task calls", () => {
    const message = reply("a1")
    message.parts = [tool("subagent", "running"), tool("subagent", "completed"), tool("task", "pending"), tool("shell", "running")]
    assert.equal(runningSubagents([message]), 2)
  })
  it("counts a background subagent while its child session runs", () => {
    const message = reply("a1")
    const background = (id: string, child: string) => ({ ...tool("subagent", "completed"), id, state: { status: "completed", metadata: { sessionID: child, status: "running" } } })
    message.parts = [background("p1", "c1"), background("p2", "c2"), background("p3", "c1")]
    assert.equal(runningSubagents([message]), 0)
    assert.equal(runningSubagents([message], new Set(["c1", "c2"])), 2)
    assert.equal(runningSubagents([message], new Set(["c2"])), 1)
  })
})
