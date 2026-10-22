import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { toPromptInput } from "../src/client"
import type { V2Form, V2Model } from "../src/engineTypes"
import { formAnswer, formToQuestion, toPermissionRequest, toProviders, toTranscript } from "../src/v2Adapter"

function model(id: string, extra: Partial<V2Model> = {}): V2Model {
  return {
    id,
    modelID: id,
    providerID: "anthropic",
    name: id.toUpperCase(),
    capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
    variants: [],
    limit: { context: 200_000, output: 32_000 },
    ...extra,
  }
}

describe("v2 catalog conversion", () => {
  it("groups models by provider for the picker and drops disabled ones", () => {
    const providers = toProviders(
      [{ id: "anthropic", name: "Anthropic" }],
      [
        model("opus", { variants: [{ id: "default" }, { id: "high", body: { effort: "high" } }] }),
        model("old", { enabled: false }),
        model("text", { capabilities: { tools: false, input: ["text"], output: ["text"] } }),
      ],
      model("opus"),
    )
    assert.equal(providers.providers.length, 1)
    const anthropic = providers.providers[0]!
    assert.equal(anthropic.name, "Anthropic")
    assert.deepEqual(Object.keys(anthropic.models), ["opus", "text"])
    assert.deepEqual(Object.keys(anthropic.models.opus!.variants!), ["high"])
    assert.equal(anthropic.models.opus!.capabilities?.attachment, true)
    assert.equal(anthropic.models.text!.capabilities?.toolcall, false)
    assert.deepEqual(providers.default, { anthropic: "opus" })
  })
})

describe("v2 transcript conversion", () => {
  it("orders stored messages oldest first and appends undelivered input as queued", () => {
    const transcript = toTranscript(
      "s",
      [
        { id: "m2", type: "assistant", time: { created: 2 }, agent: "build", model: { id: "opus", providerID: "anthropic" }, content: [{ type: "text", text: "hi" }] },
        { id: "m1", type: "user", time: { created: 1 }, text: "hello" },
        { id: "m0", type: "idle", time: { created: 3 } },
      ],
      [
        { id: "m3", sessionID: "s", time: { created: 4 }, type: "user", payload: { text: "later" }, delivery: "steer" },
        { id: "x", sessionID: "s", time: { created: 5 }, type: "synthetic", payload: { text: "note" }, delivery: "steer" },
      ],
    )
    assert.deepEqual(transcript.map((message) => [message.info.id, message.info.role, message.info.queued ?? false]), [
      ["m1", "user", false],
      ["m2", "assistant", false],
      ["m3", "user", true],
    ])
    assert.equal(transcript[1]!.info.modelID, "opus")
  })

  it("renders inline images from their data and other files by name", () => {
    const [message] = toTranscript("s", [{
      id: "u",
      type: "user",
      time: { created: 1 },
      text: "look",
      files: [
        { data: "AAA", mime: "image/png", source: { type: "inline" }, name: "shot.png" },
        { data: "aGk=", mime: "text/plain", source: { type: "uri", uri: "file:///c:/repo/a.ts" } },
      ],
    }])
    assert.equal(message!.parts[1]!.url, "data:image/png;base64,AAA")
    assert.equal(message!.parts[2]!.filename, "a.ts")
  })
})

describe("v2 prompts", () => {
  it("sends text and attachments as a v2 prompt body", () => {
    const input = toPromptInput([
      { type: "file", mime: "text/plain", filename: "src/a.ts#L1-2", url: "data:text/plain;base64,aGk=" },
      { type: "text", text: "explain" },
      { type: "file", mime: "image/png", filename: "x.png", url: "data:image/png;base64,AAA" },
    ])
    assert.deepEqual(input, {
      text: "explain",
      files: [
        { uri: "data:text/plain;base64,aGk=", name: "src/a.ts#L1-2" },
        { uri: "data:image/png;base64,AAA", name: "x.png" },
      ],
    })
  })
})

describe("v2 forms and permissions", () => {
  const form: V2Form = {
    id: "frm",
    sessionID: "s",
    title: "Setup",
    fields: [
      { key: "region", type: "string", title: "Region", options: [{ value: "eu-1", label: "Europe" }], custom: false },
      { key: "tags", type: "multiselect", title: "Tags", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] },
      { key: "confirm", type: "boolean", title: "Confirm" },
      { key: "count", type: "integer", title: "Count" },
      { key: "docs", type: "external", url: "https://example.com" },
    ],
  }

  it("asks every answerable field and maps labels back to values", () => {
    const question = formToQuestion(form)
    assert.equal(question.questions.length, 4)
    assert.equal(question.questions[0]!.custom, false)
    assert.equal(question.questions[1]!.multiple, true)
    assert.equal(question.questions[3]!.custom, true, "a field without choices takes free text")
    assert.deepEqual(formAnswer(form, [["Europe"], ["Alpha", "Beta"], ["No"], ["4.7"]]), {
      region: "eu-1",
      tags: ["a", "b"],
      confirm: false,
      count: 4,
    })
  })

  it("names the action and resources of a permission request", () => {
    const request = toPermissionRequest({ id: "p", sessionID: "s", action: "edit", resources: ["src/a.ts"], metadata: { diff: "+x" } })
    assert.deepEqual(request, { id: "p", sessionID: "s", permission: "edit", patterns: ["src/a.ts"], metadata: { diff: "+x" } })
  })
})
