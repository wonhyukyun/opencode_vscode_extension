import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { EMPTY_MODEL_CATALOG, offlineEnv } from "../src/offline"

describe("offline engine environment", () => {
  it("turns off the catalog download, the free models and the update check", () => {
    const env = offlineEnv({}, "C:/storage/offline-models.json")
    assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1")
    assert.equal(env.OPENCODE_DISABLE_FREE_MODELS, "1")
    assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1")
  })

  it("points the engine at the empty catalog", () => {
    assert.equal(offlineEnv({}, "C:/storage/offline-models.json").OPENCODE_MODELS_PATH, "C:/storage/offline-models.json")
    assert.equal(offlineEnv({ OPENCODE_MODELS_PATH: "  " }, "C:/storage/offline-models.json").OPENCODE_MODELS_PATH, "C:/storage/offline-models.json")
    assert.deepEqual(JSON.parse(EMPTY_MODEL_CATALOG), {})
  })

  it("keeps a catalog the user supplies", () => {
    assert.equal(offlineEnv({ OPENCODE_MODELS_PATH: "D:/site/models.json" }, "C:/storage/offline-models.json").OPENCODE_MODELS_PATH, "D:/site/models.json")
  })
})
