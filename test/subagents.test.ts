import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import type { V2Event } from "../src/engineTypes"
import { SUBAGENT_INSTRUCTIONS, SubagentBackgrounder, withInstructions } from "../src/subagents"
import { V2EventTranslator } from "../src/v2Events"
import type { OpenCodeEvent } from "../src/types"

const captured = JSON.parse(readFileSync(path.join("test", "fixtures", "v2-events.json"), "utf8")) as Record<string, { sessionID: string; events: V2Event[] }>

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

describe("subagent backgrounding", () => {
  it("reports a captured foreground subagent once, when its child session runs", () => {
    const { sessionID, events } = captured.subagent!
    const translator = new V2EventTranslator()
    const backgrounder = new SubagentBackgrounder()
    const reported: string[] = []
    for (const input of events) {
      for (const event of translator.translate(input)) {
        const blocked = backgrounder.sessionToBackground(event)
        if (blocked) reported.push(blocked)
      }
    }
    assert.deepEqual(reported, [sessionID])
  })
  it("waits for the child session before reporting", () => {
    const backgrounder = new SubagentBackgrounder()
    assert.equal(backgrounder.sessionToBackground(subagentPart("pending")), undefined)
    assert.equal(backgrounder.sessionToBackground(subagentPart("running")), undefined)
    assert.equal(backgrounder.sessionToBackground(subagentPart("running", { child: "child" })), "parent")
    assert.equal(backgrounder.sessionToBackground(subagentPart("running", { child: "child" })), undefined)
  })
  it("reports each call of a response", () => {
    const backgrounder = new SubagentBackgrounder()
    assert.equal(backgrounder.sessionToBackground(subagentPart("running", { child: "a", callID: "c1" })), "parent")
    assert.equal(backgrounder.sessionToBackground(subagentPart("running", { child: "b", callID: "c2" })), "parent")
  })
  it("leaves a call the model already put in the background", () => {
    const backgrounder = new SubagentBackgrounder()
    assert.equal(backgrounder.sessionToBackground(subagentPart("running", { child: "child", background: true })), undefined)
  })
  it("ignores other tools and finished calls", () => {
    const backgrounder = new SubagentBackgrounder()
    const shell = subagentPart("running", { child: "child" })
    shell.properties.part.tool = "shell"
    assert.equal(backgrounder.sessionToBackground(shell), undefined)
    assert.equal(backgrounder.sessionToBackground(subagentPart("completed", { child: "child" })), undefined)
  })
})

describe("subagent instructions", () => {
  it("tells the agent to background subagents and to order dependent tasks", () => {
    assert.match(SUBAGENT_INSTRUCTIONS, /background: true/)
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
