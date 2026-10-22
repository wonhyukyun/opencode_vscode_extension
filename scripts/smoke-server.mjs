// Starts the bundled engine in a throwaway data directory and drives it through the extension's own
// API client, so a route or shape the engine changed fails here rather than in the editor.
import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"

const root = await mkdtemp(path.join(tmpdir(), "opencode-integrated-smoke-"))
const workspace = path.join(root, "workspace")
const bundle = path.join(root, "smoke-client.mjs")
await build({
  stdin: {
    contents: 'export { OpenCodeClient } from "./src/client"; export { engineConfigContent, MINI_SWE_AGENT } from "./src/harness"; export { PERMISSION_MODE_RULES } from "./src/types"',
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: bundle,
  logLevel: "silent",
})
const { OpenCodeClient, engineConfigContent, MINI_SWE_AGENT, PERMISSION_MODE_RULES } = await import(pathToFileURL(bundle).href)

const binary = path.resolve("bin", "win32-x64", "opencode.exe")
const port = await freePort()
const baseUrl = `http://127.0.0.1:${port}`
const password = "smoke-test-only"
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const config = engineConfigContent(undefined, { enabled: true, stepLimit: 0, shell: "auto" }, { platform: process.platform, find: () => false })
await import("node:fs/promises").then((fs) => fs.mkdir(workspace, { recursive: true }))
await writeFile(path.join(workspace, "notes.txt"), "hello\n")

const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--log-level", "error"], {
  cwd: workspace,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    XDG_STATE_HOME: path.join(root, "state"),
    OPENCODE_CONFIG_CONTENT: config.content,
    OPENCODE_SERVER_USERNAME: "opencode",
    OPENCODE_SERVER_PASSWORD: password,
  },
})

let stderr = ""
child.stderr.setEncoding("utf8")
child.stderr.on("data", (chunk) => (stderr += chunk))

const check = (condition, message) => {
  if (!condition) throw new Error(message)
}

try {
  const info = await waitForServer()
  const client = new OpenCodeClient(baseUrl, workspace, authorization)
  const created = await client.createSession()
  check(created.id?.startsWith("ses"), "Session creation did not return an id")

  const [providers, agents, commands, skills, mcp, permissions, questions, statuses] = await Promise.all([
    client.providers(), client.agents(), client.commands(), client.listSkills(), client.mcpStatus(),
    client.permissions(), client.questions(), client.sessionStatuses(),
  ])
  check(providers.providers.some((provider) => Object.keys(provider.models).length > 0), "The model catalog is empty")
  check(agents.some((agent) => agent.name === "build"), `The build agent is missing: ${JSON.stringify(agents).slice(0, 800)}`)
  // Config agents finish loading after the built-ins; the extension re-reads on agent.updated.
  let harness = agents
  for (let attempt = 0; attempt < 40 && !harness.some((agent) => agent.name === MINI_SWE_AGENT); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    harness = await client.agents()
  }
  check(harness.some((agent) => agent.name === MINI_SWE_AGENT), "The Mini-SWE-V2 harness agent was not registered")
  check(Array.isArray(commands) && Array.isArray(skills), "Commands or skills returned an unexpected shape")
  check(typeof mcp === "object" && mcp !== null && !Array.isArray(mcp), "MCP status returned an unexpected shape")
  check(Array.isArray(permissions) && Array.isArray(questions), "Pending interactions returned an unexpected shape")
  check(typeof statuses === "object" && statuses !== null, "Session status returned an unexpected shape")

  const sessions = await client.listSessions(5)
  check(sessions.some((session) => session.id === created.id), "Created session was not returned by the project session list")
  const global = await client.listGlobalSessions(5)
  check(global.some((session) => session.id === created.id), "Created session was not returned by the cross-project session list")
  check((await client.getMessages(created.id)).length === 0, "A new session should have no messages")
  check(await client.updateSessionPermission(created.id, PERMISSION_MODE_RULES.manual), "Session permission update failed")
  const files = await client.findFiles("notes", 5)
  check(files.some((file) => file.endsWith("notes.txt")), `File search did not find notes.txt: ${JSON.stringify(files)}`)
  await client.abort(created.id)
  await client.deleteSession(created.id)
  console.log(`Smoke test passed with bundled engine ${info.version}`)
} finally {
  child.kill()
  await new Promise((resolve) => child.once("exit", resolve))
  const resolvedRoot = path.resolve(root)
  if (!resolvedRoot.startsWith(path.resolve(tmpdir()))) throw new Error(`Refusing to remove unexpected path: ${resolvedRoot}`)
  await rm(resolvedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

async function waitForServer() {
  for (let index = 0; index < 200; index++) {
    if (child.exitCode !== null) throw new Error(`Engine exited early: ${stderr}`)
    try {
      const response = await fetch(`${baseUrl}/api/info`, { headers: { authorization }, signal: AbortSignal.timeout(1_000) })
      if (response.ok) return await response.json()
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Engine did not start: ${stderr}`)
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
