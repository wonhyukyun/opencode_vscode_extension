import { spawn } from "node:child_process"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"

const root = await mkdtemp(path.join(tmpdir(), "oc-probe-"))
const projA = path.join(root, "projA"); const projB = path.join(root, "projB")
await mkdir(projA); await mkdir(projB)
const binary = path.resolve("bin", "win32-x64", "opencode.exe")
const port = await freePort()
const baseUrl = `http://127.0.0.1:${port}`
const password = "probe"
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--log-level", "ERROR"], {
  cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, XDG_DATA_HOME: path.join(root, "data"), XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"), XDG_STATE_HOME: path.join(root, "state"),
    OPENCODE_CONFIG_CONTENT: '{"plugin":[]}', OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_SERVER_PASSWORD: password },
})
let stderr = ""; child.stderr.setEncoding("utf8"); child.stderr.on("data", (c) => (stderr += c))
const H = (dir) => ({ "content-type": "application/json", "x-opencode-directory": encodeURIComponent(dir), authorization })
try {
  await waitForServer()
  const a = await json("/session", { method: "POST", headers: H(projA), body: "{}" })
  const b = await json("/session", { method: "POST", headers: H(projB), body: "{}" })
  console.log("A dir:", a.directory, "| B dir:", b.directory)
  for (const q of ["?scope=project&roots=true&limit=50", "?scope=all&roots=true&limit=50", "?roots=true&limit=50", "?scope=global&roots=true&limit=50"]) {
    try {
      const r = await json("/session" + q, { headers: H(projA) })
      console.log(q, "=>", Array.isArray(r) ? r.length : typeof r, Array.isArray(r) ? JSON.stringify(r.map(s => s.directory)) : "")
    } catch (e) { console.log(q, "=> ERROR", String(e.message).slice(0, 200)) }
  }
  try { const spec = await json("/doc"); const p = spec?.paths?.["/session"]?.get?.parameters; console.log("params:", JSON.stringify(p)) } catch (e) { console.log("/doc err", e.message.slice(0,120)) }
  try { const pr = await json("/project", { headers: H(projA) }); console.log("/project:", JSON.stringify(pr).slice(0, 600)) } catch (e) { console.log("/project err", e.message.slice(0,120)) }
} finally {
  child.kill(); await new Promise((r) => child.once("exit", r))
  await rm(root, { recursive: true, force: true })
}
async function json(url, init = {}) {
  const headers = { authorization, ...(init.headers ?? {}) }
  const res = await fetch(`${baseUrl}${url}`, { ...init, headers, signal: AbortSignal.timeout(20000) })
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status}: ${text.slice(0,200)}`)
  return text ? JSON.parse(text) : true
}
async function waitForServer() {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`exited: ${stderr}`)
    try { const h = await json("/global/health"); if (h.healthy) return } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`no start: ${stderr}`)
}
