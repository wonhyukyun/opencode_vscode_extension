// End-to-end check against the bundled engine with a live (free) model: drives the extension's API
// client and event reducer through a tool call, a question, a permission prompt, a message sent
// while a subagent runs, the active-subagent count of a background subagent, independent subagent
// tasks launched together, and dependent subagent tasks run in order. Needs network access. Model: E2E_MODEL (provider/model).
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"

const [providerID, ...rest] = (process.env.E2E_MODEL ?? "opencode/deepseek-v4.1-flash-free").split("/")
const model = { providerID, modelID: rest.join("/"), agent: "build" }
const root = await mkdtemp(path.join(tmpdir(), "opencode-integrated-e2e-"))
const workspace = path.join(root, "workspace")
await mkdir(workspace, { recursive: true })
await writeFile(path.join(workspace, "notes.txt"), "hello\nworld\n")
const bundle = path.join(root, "e2e-client.mjs")
await build({
  stdin: {
    contents: 'export { OpenCodeClient } from "./src/client"; export { applyOpenCodeEvent } from "./src/eventReducer"; export { PERMISSION_MODE_RULES } from "./src/types"; export { BusySessions, SUBAGENT_INSTRUCTIONS, withInstructions } from "./src/subagents"; export { runningSubagents } from "./src/queue"',
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "silent",
})
const { OpenCodeClient, applyOpenCodeEvent, PERMISSION_MODE_RULES, BusySessions, SUBAGENT_INSTRUCTIONS, withInstructions, runningSubagents } = await import(pathToFileURL(bundle).href)
// What OpenCodeServer.start does when opencodeIntegrated.subagents.instructions is on.
const instructions = path.join(root, "subagent-instructions.md")
await writeFile(instructions, SUBAGENT_INSTRUCTIONS)

const port = await freePort()
const password = "e2e-only"
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const child = spawn(path.resolve("bin", "win32-x64", "opencode.exe"), ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--log-level", "error"], {
  cwd: workspace,
  windowsHide: true,
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...process.env,
    HOME: root, USERPROFILE: root,
    XDG_DATA_HOME: path.join(root, "data"), XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"), XDG_STATE_HOME: path.join(root, "state"),
    OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_CONFIG_CONTENT: withInstructions(undefined, instructions),
  },
})

const t0 = Date.now()
const log = (text) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${text}`)
const listeners = new Set()
const states = new Map()
const controller = new AbortController()
/** Child sessions per parent, with when each started and finished. */
const children = new Map()
/** Running sessions, tracked as ChatViewProvider.onEvent does for the Subagents count. */
const busy = new BusySessions()
const activeSubagents = (sessionID) => runningSubagents(states.get(sessionID)?.messages ?? [], new Set(busy.ids()))

try {
  await waitForServer()
  const client = new OpenCodeClient(`http://127.0.0.1:${port}`, workspace, authorization)
  void client.subscribe((event) => {
    const sessionID = event.properties.sessionID ?? event.properties.part?.sessionID ?? event.properties.info?.sessionID
    if (sessionID) states.set(sessionID, applyOpenCodeEvent(states.get(sessionID) ?? { messages: [], busy: false }, event))
    if (event.type === "session.created" && event.properties.info?.parentID) {
      const list = children.get(event.properties.info.parentID) ?? []
      list.push({ id: event.properties.info.id, started: Date.now() })
      children.set(event.properties.info.parentID, list)
    }
    if (event.type === "session.status" && event.properties.status?.type === "idle") {
      for (const list of children.values()) for (const item of list) if (item.id === sessionID) item.finished ??= Date.now()
    }
    busy.apply(event)
    for (const listener of listeners) listener(event)
  }, controller.signal)
  await client.providers()

  const run = async (name, scenario) => {
    const started = Date.now()
    try {
      await scenario()
      log(`PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
    } catch (error) {
      log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
  }

  await run("tool call streams the same transcript the engine stores", async () => {
    const session = await client.createSession()
    await client.sendPrompt(session.id, [{ type: "text", text: "Read notes.txt with your read tool and reply with its two lines in reverse order, nothing else." }], model)
    await idle(session.id, 120_000)
    const live = shape(states.get(session.id).messages)
    const stored = shape(await client.getMessages(session.id))
    assertEqual(live, stored, "live transcript differs from stored transcript")
    const read = stored.flatMap((message) => message.parts).find((part) => part.tool === "read")
    if (read?.status !== "completed") throw new Error("read tool did not complete")
  })

  await run("question form round trip", async () => {
    const session = await client.createSession()
    const asked = waitFor((event) => event.type === "question.asked" && event.properties.sessionID === session.id, 120_000)
    await client.sendPrompt(session.id, [{ type: "text", text: "Use the question tool to ask me whether I prefer Red or Blue (two options). Then tell me what I picked." }], model)
    const question = (await asked).properties
    if (!question.questions[0]?.options.some((option) => option.label.toLowerCase() === "blue")) throw new Error("question has no Blue option")
    const blue = question.questions[0].options.find((option) => option.label.toLowerCase() === "blue").label
    await client.replyQuestion(question.id, [[blue]])
    await idle(session.id, 120_000)
    const text = lastText(session.id)
    if (!/blue/i.test(text)) throw new Error(`reply does not mention the answer: ${text}`)
    if ((await client.questions()).some((item) => item.id === question.id)) throw new Error("question still pending")
  })

  await run("shell permission prompt and reply", async () => {
    const session = await client.createSession()
    await client.updateSessionPermission(session.id, PERMISSION_MODE_RULES.manual)
    const asked = waitFor((event) => event.type === "permission.asked" && event.properties.sessionID === session.id, 120_000)
    await client.sendPrompt(session.id, [{ type: "text", text: "Run the shell command: echo e2e-permission-ok . Then reply with its output." }], model)
    const request = (await asked).properties
    if (request.permission !== "shell" || !String(request.metadata?.command ?? "").includes("echo")) throw new Error(`unexpected request ${JSON.stringify(request)}`)
    const pending = await client.permissions()
    if (!pending.some((item) => item.id === request.id)) throw new Error("request missing from the pending list")
    await client.replyPermission(request.id, "once")
    await idle(session.id, 120_000)
    const shell = states.get(session.id).messages.flatMap((message) => message.parts).find((part) => part.tool === "shell")
    if (!String(shell?.state?.output ?? "").includes("e2e-permission-ok")) throw new Error("shell output missing")
  })

  await run("a message sent while a subagent runs reaches the main agent", async () => {
    const session = await client.createSession()
    await client.sendPrompt(session.id, [{ type: "text", text: "Use the subagent tool (agent: general) with the prompt: 'Run the shell command `sleep 40 && echo slept` and report its output.' When its result arrives, report it." }], model)
    await until(() => (children.get(session.id) ?? []).length > 0, 120_000, "subagent never started")
    await new Promise((resolve) => setTimeout(resolve, 3000))
    log("  subagent running; sending a message to the main agent")
    const before = states.get(session.id).messages.length
    await client.sendPrompt(session.id, [{ type: "text", text: "Meanwhile: what is 2+2? Answer with just the number." }], model)
    const sent = Date.now()
    await until(() => states.get(session.id).messages.slice(before).some((message) =>
      message.info.role === "assistant" && message.parts.some((part) => part.type === "text" && /\b4\b/.test(String(part.text)))), 60_000, "main agent did not answer while the subagent ran")
    const waited = (Date.now() - sent) / 1000
    if (children.get(session.id)[0].finished) throw new Error(`answer took ${waited}s, so it waited for the subagent`)
    log(`  main agent answered ${waited.toFixed(1)}s after the message, before the subagent finished`)
    const queued = states.get(session.id).messages.filter((message) => message.info.queued)
    if (queued.length) throw new Error("a delivered message is still marked queued")
  })

  await run("a background subagent counts as active until it finishes, and its result arrives later", async () => {
    const session = await client.createSession()
    await client.sendPrompt(session.id, [{ type: "text", text: "Use the subagent tool (agent: general) with the prompt: 'Run the shell command `sleep 40 && echo slept` and report its output.' When its result arrives, report it." }], model)
    await until(() => (children.get(session.id) ?? []).length > 0, 120_000, "subagent never started")
    const child = children.get(session.id)[0]
    await until(() => states.get(session.id)?.busy === false || child.finished, 60_000, "main agent never ended its turn")
    if (child.finished) throw new Error("the main agent blocked until the subagent finished")
    if (activeSubagents(session.id) !== 1) throw new Error(`${activeSubagents(session.id)} active subagents while one works in the background`)
    log(`  main agent ended its turn ${((Date.now() - child.started) / 1000).toFixed(1)}s after the subagent started; 1 subagent active`)
    await until(() => child.finished, 120_000, "subagent never finished")
    await until(() => /slept/.test(lastText(session.id)) && states.get(session.id)?.busy === false, 120_000, "the result never reached the main agent")
    if (activeSubagents(session.id) !== 0) throw new Error(`${activeSubagents(session.id)} active subagents after the subagent finished`)
    log(`  result delivered ${((Date.now() - child.started) / 1000).toFixed(1)}s after the subagent started; 0 subagents active`)
  })

  await run("independent tasks are delegated to subagents launched together", async () => {
    const session = await client.createSession()
    await client.sendPrompt(session.id, [{ type: "text", text: "Use subagents for these two tasks. Task A: run the shell command `sleep 20 && echo A > one.txt`. Task B: run the shell command `sleep 20 && echo B > two.txt`. Tell me when both are done." }], model)
    await until(() => (children.get(session.id) ?? []).length >= 2, 120_000, `only ${(children.get(session.id) ?? []).length} subagents were launched`)
    const [first, second] = children.get(session.id)
    if (first.finished && second.started > first.finished) throw new Error("the second subagent started only after the first finished")
    await until(() => activeSubagents(session.id) === 2 || children.get(session.id).some((item) => item.finished), 30_000, "never showed 2 active subagents")
    if (activeSubagents(session.id) !== 2) throw new Error(`${activeSubagents(session.id)} active subagents while two work`)
    log(`  second subagent started ${((second.started - first.started) / 1000).toFixed(1)}s after the first; 2 subagents active`)
    await until(() => children.get(session.id).every((item) => item.finished) && states.get(session.id)?.busy === false, 300_000, "the two subagents never finished")
    for (const file of ["one.txt", "two.txt"]) await readFile(path.join(workspace, file), "utf8")
  })

  await run("dependent subagent tasks run one after another", async () => {
    const session = await client.createSession()
    await client.sendPrompt(session.id, [{ type: "text", text: "Delegate these two tasks to subagents (agent: general), one subagent per task; do not do them yourself. Task A: run the shell command `sleep 15 && echo 21 > a.txt`. Task B: read the number in a.txt and write twice that number to b.txt. When both are done, tell me the content of b.txt." }], model)
    await until(() => (children.get(session.id) ?? []).length >= 2 && children.get(session.id).every((item) => item.finished) && states.get(session.id)?.busy === false, 300_000, "the two subagents never finished")
    const [first, second] = children.get(session.id)
    if (second.started < first.finished) throw new Error(`task B started ${((first.finished - second.started) / 1000).toFixed(1)}s before task A finished`)
    log(`  task B started ${((second.started - first.finished) / 1000).toFixed(1)}s after task A finished`)
    const result = (await readFile(path.join(workspace, "b.txt"), "utf8")).trim()
    if (result !== "42") throw new Error(`b.txt holds ${result}`)
  })
} finally {
  controller.abort()
  child.kill()
  await new Promise((resolve) => child.once("exit", resolve))
  const resolvedRoot = path.resolve(root)
  if (resolvedRoot.startsWith(path.resolve(tmpdir()))) await rm(resolvedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

function shape(messages) {
  return messages.map((message) => ({
    id: message.info.id,
    role: message.info.role,
    parts: message.parts.filter((part) => part.type !== "retry").map((part) => ({ id: part.id, type: part.type, text: part.text, tool: part.tool, status: part.state?.status, output: part.state?.output })),
  }))
}

function lastText(sessionID) {
  const assistant = states.get(sessionID).messages.filter((message) => message.info.role === "assistant")
  return assistant.flatMap((message) => message.parts).filter((part) => part.type === "text").map((part) => part.text).join("\n")
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${message}\n  live:   ${a.slice(0, 600)}\n  stored: ${b.slice(0, 600)}`)
}

function waitFor(predicate, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error("timed out waiting for an event")) }, timeout)
    const listener = (event) => {
      if (!predicate(event)) return
      clearTimeout(timer)
      listeners.delete(listener)
      resolve(event)
    }
    listeners.add(listener)
  })
}

async function until(check, timeout, message) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(message)
}

async function idle(sessionID, timeout) {
  await until(() => states.get(sessionID)?.busy === true || states.get(sessionID)?.messages.some((m) => m.info.role === "assistant"), timeout, "session never started")
  await until(() => states.get(sessionID)?.busy === false, timeout, "session did not finish")
  if (states.get(sessionID).error) throw new Error(`session failed: ${states.get(sessionID).error}`)
}

async function waitForServer() {
  for (let index = 0; index < 200; index++) {
    if (child.exitCode !== null) throw new Error("Engine exited early")
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/info`, { headers: { authorization }, signal: AbortSignal.timeout(1_000) })
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("Engine did not start")
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") return reject(new Error("Could not allocate port"))
      server.close((error) => (error ? reject(error) : resolve(address.port)))
    })
  })
}
