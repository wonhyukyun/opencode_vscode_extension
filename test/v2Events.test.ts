import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import type { V2Event, V2Message } from "../src/engineTypes"
import { applyOpenCodeEvent, type EventState } from "../src/eventReducer"
import { formAnswer, toTranscript } from "../src/v2Adapter"
import { V2EventTranslator } from "../src/v2Events"
import type { MessageWithParts, OpenCodeEvent } from "../src/types"

/** Captured from engine 2.1.2: a read-tool reply, a shell permission, a question, a foreground subagent. */
const captured = JSON.parse(readFileSync(path.join("test", "fixtures", "v2-events.json"), "utf8")) as Record<"read" | "permission" | "question" | "subagent", { sessionID: string; events: V2Event[]; messages?: V2Message[] }>

function replay(events: readonly V2Event[], translator = new V2EventTranslator(), sessionID?: string) {
  let state: EventState = { messages: [], busy: false }
  const emitted: OpenCodeEvent[] = []
  for (const input of events) {
    for (const event of translator.translate(input)) {
      emitted.push(event)
      const owner = event.properties.sessionID ?? event.properties.info?.sessionID
      if (!sessionID || owner === sessionID) state = applyOpenCodeEvent(state, event)
    }
  }
  return { state, emitted, translator }
}

/** What the transcript shows, without timestamps that legitimately differ between stream and store. */
function shape(messages: readonly MessageWithParts[]) {
  return messages.map((message) => ({
    id: message.info.id,
    role: message.info.role,
    queued: message.info.queued ?? false,
    modelID: message.info.modelID,
    parts: message.parts.map((part) => {
      const state = (part.state ?? {}) as { status?: string; output?: string; input?: unknown }
      return { id: part.id, type: part.type, text: part.text, tool: part.tool, status: state.status, output: state.output, input: state.input }
    }),
  }))
}

describe("v2 event translation", () => {
  it("streams the same transcript the engine returns on reload", () => {
    const { sessionID, events, messages } = captured.read
    const live = replay(events, undefined, sessionID).state.messages
    const stored = toTranscript(sessionID, messages!)
    assert.deepEqual(shape(live), shape(stored))
    const last = live.at(-1)!
    assert.equal(last.parts[0]!.text, "world\nhello")
    assert.equal((live[1]!.parts[0]!.state as { output: string }).output, "Read file notes.txt, lines 1-2\n1: hello\n2: world")
  })

  it("reports busy while the session executes", () => {
    const { sessionID, events } = captured.read
    const started = events.findIndex((event) => event.type === "session.execution.started")
    assert.equal(replay(events.slice(0, started + 1), undefined, sessionID).state.busy, true)
    assert.equal(replay(events, undefined, sessionID).state.busy, false)
  })

  it("keeps sent input queued until the engine delivers it", () => {
    const { sessionID, events } = captured.read
    const delivered = events.findIndex((event) => event.type === "session.inbox.delivered")
    const before = replay(events.slice(0, delivered), undefined, sessionID).state.messages
    assert.equal(before[0]!.info.queued, true)
    assert.match(String(before[0]!.parts[0]!.text), /^Read the file notes\.txt/)
    const after = replay(events.slice(0, delivered + 1), undefined, sessionID).state.messages
    assert.equal(after[0]!.info.queued, undefined)
  })

  it("turns a shell permission into the permission card's request", () => {
    const { emitted, translator } = replay(captured.permission.events)
    const asked = emitted.find((event) => event.type === "permission.asked")!
    assert.equal(asked.properties.permission, "shell")
    assert.deepEqual(asked.properties.patterns, ["echo hi-from-bash"])
    assert.equal(asked.properties.metadata.command, "echo hi-from-bash")
    assert.ok(emitted.some((event) => event.type === "permission.replied" && event.properties.requestID === asked.properties.id))
    assert.equal(translator.permissionSession(asked.properties.id), undefined)
  })

  it("shows a question form as a question and maps the answer back to its field", () => {
    const { emitted, translator } = replay(captured.question.events)
    const asked = emitted.find((event) => event.type === "question.asked")!
    assert.equal(asked.properties.sessionID, captured.question.sessionID)
    const [question] = asked.properties.questions
    assert.equal(question.header, "Color preference")
    assert.equal(question.question, "Which color do you prefer?")
    assert.deepEqual(question.options.map((option: { label: string }) => option.label), ["Red", "Blue"])
    assert.equal(question.multiple, false)
    const form = translator.form(asked.properties.id)!
    assert.deepEqual(formAnswer(form, [["Blue"]]), { q0: "Blue" })
  })

  it("tracks a foreground subagent until it returns", () => {
    const { sessionID, events } = captured.subagent
    const progress = events.findIndex((event) => event.type === "session.tool.progress" && event.data.sessionID === sessionID)
    const running = replay(events.slice(0, progress + 1))
    assert.equal(running.translator.runningSubagents(sessionID), 1)
    const child = running.emitted.find((event) => event.type === "session.created" && event.properties.info.parentID === sessionID)
    assert.ok(child, "child session announces its parent")
    assert.equal(replay(events).translator.runningSubagents(sessionID), 0)
  })

  it("keeps streaming into a reply that was reloaded mid-stream", () => {
    const { sessionID, events, messages } = captured.read
    const started = events.findIndex((event) => event.type === "session.text.started")
    // The chat is reopened right after the final text began: the reload holds it as an empty item.
    const snapshot = replay(events.slice(0, started + 1), undefined, sessionID).state.messages
    const translator = new V2EventTranslator()
    translator.seed(sessionID, snapshot)
    let state: EventState = { messages: snapshot.map((message) => ({ info: { ...message.info }, parts: message.parts.map((part) => ({ ...part })) })), busy: true }
    for (const input of events.slice(started + 1)) for (const event of translator.translate(input)) state = applyOpenCodeEvent(state, event)
    assert.deepEqual(shape(state.messages), shape(toTranscript(sessionID, messages!)))
  })

  it("clears the Queued badge of input loaded from the inbox once it is delivered", () => {
    const { sessionID, events } = captured.read
    const delivered = events.findIndex((event) => event.type === "session.inbox.delivered")
    const snapshot = replay(events.slice(0, delivered), undefined, sessionID).state.messages
    const translator = new V2EventTranslator()
    translator.seed(sessionID, snapshot)
    const [update] = translator.translate(events[delivered]!)
    assert.equal(update?.type, "message.updated")
    assert.equal(update!.properties.info.queued, undefined)
  })

  it("continues a loaded reply instead of duplicating its parts", () => {
    const { sessionID, events, messages } = captured.read
    const stored = toTranscript(sessionID, messages!)
    const translator = new V2EventTranslator()
    translator.seed(sessionID, stored)
    const success = events.find((event) => event.type === "session.tool.success")!
    const [update] = translator.translate(success)
    assert.equal(update!.properties.part.id, stored[1]!.parts[0]!.id)
  })
})
