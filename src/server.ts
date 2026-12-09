import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import * as vscode from "vscode"
import { resolveBundledBinary } from "./binary"
import { engineConfigContent, type HarnessShellSetting } from "./harness"
import { EMPTY_MODEL_CATALOG, offlineEnv } from "./offline"
import { SUBAGENT_INSTRUCTIONS, withInstructions } from "./subagents"
import { backupV1Database, engineDataDirectory } from "./v1Backup"

const START_TIMEOUT_MS = 20_000
const V1_BACKUP_STATE = "v1DatabaseBackedUp"

export class OpenCodeServer implements vscode.Disposable {
  private child: ChildProcessWithoutNullStreams | undefined
  private startPromise: Promise<string> | undefined
  private baseUrlValue: string | undefined
  private authorizationValue: string | undefined
  private readonly output = vscode.window.createOutputChannel("OpenCode Integrated")

  constructor(private readonly context: vscode.ExtensionContext) {
    context.subscriptions.push(this.output)
  }

  get baseUrl(): string {
    if (!this.baseUrlValue) throw new Error("OpenCode engine has not started")
    return this.baseUrlValue
  }

  get authorization(): string {
    if (!this.authorizationValue) throw new Error("OpenCode engine has not started")
    return this.authorizationValue
  }

  async start(): Promise<string> {
    if (this.baseUrlValue && this.child && !this.child.killed) return this.baseUrlValue
    if (this.startPromise) return this.startPromise
    this.startPromise = this.startOnce().finally(() => {
      this.startPromise = undefined
    })
    return this.startPromise
  }

  private async startOnce(): Promise<string> {
    const override = vscode.workspace.getConfiguration("opencodeIntegrated").get<string>("binaryPath", "")
    const binary = resolveBundledBinary(this.context.extensionPath, override)
    const port = await getFreePort()
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? this.context.globalStorageUri.fsPath
    const baseUrl = `http://127.0.0.1:${port}`
    const password = randomBytes(32).toString("base64url")
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
    const settings = vscode.workspace.getConfiguration("opencodeIntegrated")
    const shellSetting = settings.get<HarnessShellSetting>("harness.miniSweV2.shell", "auto")
    const engineConfig = engineConfigContent(
      process.env.OPENCODE_CONFIG_CONTENT,
      {
        enabled: settings.get<boolean>("harness.miniSweV2.enabled", true),
        stepLimit: settings.get<number>("harness.miniSweV2.stepLimit", 0),
        shell: shellSetting,
      },
      { platform: process.platform, shellEnv: process.env.SHELL, find: onPath },
    )
    const instructions = settings.get<boolean>("subagents.instructions", true) ? await this.writeSubagentInstructions() : undefined
    const configContent = instructions ? withInstructions(engineConfig.content, instructions) : engineConfig.content
    const offline = settings.get<boolean>("offline", true) ? await this.offlineEnvironment() : {}

    await this.backupV1Database()
    this.output.appendLine(`Starting bundled OpenCode engine (${binary})`)
    if (offline.OPENCODE_MODELS_PATH) this.output.appendLine("Offline mode: only the providers in opencode.json are available.")
    if (engineConfig.shell) {
      this.output.appendLine(`Mini-SWE-V2 harness registered for ${engineConfig.shell}`)
      if (shellSetting !== "auto" && shellSetting !== engineConfig.shell) {
        this.output.appendLine(`Mini-SWE-V2 shell "${shellSetting}" was not found or was overridden; the engine will use ${engineConfig.shell}.`)
      }
    }
    const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--log-level", "warn"], {
      cwd: workspace,
      env: {
        ...process.env,
        ...offline,
        OPENCODE_CALLER: "vscode-integrated",
        OPENCODE_SERVER_USERNAME: "opencode",
        OPENCODE_SERVER_PASSWORD: password,
        ...(configContent === undefined ? {} : { OPENCODE_CONFIG_CONTENT: configContent }),
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.child = child
    child.stdin.end()
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (text: string) => this.output.append(text))
    child.stderr.on("data", (text: string) => this.output.append(text))
    child.once("exit", (code, signal) => {
      this.output.appendLine(`OpenCode engine stopped (code=${code}, signal=${signal})`)
      if (this.child === child) {
        this.child = undefined
        this.baseUrlValue = undefined
        this.authorizationValue = undefined
      }
    })

    try {
      await waitForHealth(baseUrl, child, authorization)
      this.baseUrlValue = baseUrl
      this.authorizationValue = authorization
      this.output.appendLine(`OpenCode engine ready at ${baseUrl}`)
      return baseUrl
    } catch (error) {
      child.kill()
      throw error
    }
  }

  get isRunning(): boolean {
    return Boolean(this.baseUrlValue && this.child && !this.child.killed)
  }

  /**
   * OpenCode 2 migrates the 1.x database in place on first start, and 1.x cannot open it again
   * afterwards. Copy it aside once so the user can go back to a 1.x engine with their history.
   */
  private async backupV1Database(): Promise<void> {
    if (this.context.globalState.get<boolean>(V1_BACKUP_STATE)) return
    try {
      const backup = await backupV1Database(engineDataDirectory(process.env, os.homedir()))
      if (backup) this.output.appendLine(`Backed up the OpenCode 1.x database to ${backup} before the OpenCode 2 engine migrates it.`)
      await this.context.globalState.update(V1_BACKUP_STATE, true)
    } catch (error) {
      // A failed copy must not keep the engine from starting; it is retried on the next start.
      this.output.appendLine(`Could not back up the OpenCode 1.x database: ${errorText(error)}`)
    }
  }

  /** Writes the empty model catalog and returns the environment that keeps the engine off the internet. */
  private async offlineEnvironment(): Promise<Record<string, string>> {
    const directory = this.context.globalStorageUri.fsPath
    const file = path.join(directory, "offline-models.json")
    try {
      await fs.promises.mkdir(directory, { recursive: true })
      await fs.promises.writeFile(file, EMPTY_MODEL_CATALOG, "utf8")
      return offlineEnv(process.env, file)
    } catch (error) {
      // Without the file the engine would fall back to its built-in catalog, so say so.
      this.output.appendLine(`Could not write the empty model catalog; hosted providers stay listed: ${errorText(error)}`)
      const env = offlineEnv(process.env, "")
      if (!env.OPENCODE_MODELS_PATH) delete env.OPENCODE_MODELS_PATH
      return env
    }
  }

  /** Writes the subagent rules where the engine can read them as an instruction file. */
  private async writeSubagentInstructions(): Promise<string | undefined> {
    const directory = this.context.globalStorageUri.fsPath
    const file = path.join(directory, "subagent-instructions.md")
    try {
      await fs.promises.mkdir(directory, { recursive: true })
      await fs.promises.writeFile(file, SUBAGENT_INSTRUCTIONS, "utf8")
      return file
    } catch (error) {
      // The engine still starts; only the delegation rules are missing.
      this.output.appendLine(`Could not write the subagent instructions: ${errorText(error)}`)
      return undefined
    }
  }

  log(text: string): void {
    this.output.appendLine(text)
  }

  showLogs(): void {
    this.output.show(true)
  }

  dispose(): void {
    this.child?.kill()
    this.child = undefined
    this.baseUrlValue = undefined
    this.authorizationValue = undefined
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        reject(new Error("Could not allocate a local port"))
        return
      }
      const port = address.port
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

async function waitForHealth(
  baseUrl: string,
  child: ChildProcessWithoutNullStreams,
  authorization: string,
): Promise<void> {
  const started = Date.now()
  let lastError: unknown
  while (Date.now() - started < START_TIMEOUT_MS) {
    if (child.exitCode !== null) throw new Error(`Bundled OpenCode engine exited with code ${child.exitCode}`)
    try {
      const response = await fetch(`${baseUrl}/api/info`, {
        headers: { Authorization: authorization },
        signal: AbortSignal.timeout(1_000),
      })
      if (response.ok) return
      lastError = new Error(`Health check returned HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`Bundled OpenCode engine did not become ready: ${errorText(lastError)}`)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** True when `command` resolves to a file on PATH, honoring PATHEXT on Windows. */
function onPath(command: string): boolean {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""]
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory) continue
    for (const extension of extensions) {
      try {
        if (fs.statSync(path.join(directory, command + extension)).isFile()) return true
      } catch {}
    }
  }
  return false
}
