// Bundles the built VSIX with installer/install.bat and install.ps1 into
// artifacts/<name>-<version>-<target>-setup.zip (one top-level folder).
import { copyFile, mkdir, readFile, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"
import process from "node:process"

const target = process.argv.find((value) => value.startsWith("--target="))?.split("=")[1] ?? "win32-x64"
const manifest = JSON.parse(await readFile("package.json", "utf8"))
const base = `${manifest.name}-${manifest.version}-${target}`
const vsix = path.join("artifacts", `${base}.vsix`)
if (!existsSync(vsix)) {
  console.error(`Missing ${vsix}; run the VSIX packaging first.`)
  process.exit(1)
}

const stageRoot = path.join("artifacts", "setup-stage")
const stage = path.join(stageRoot, base)
const zip = path.join("artifacts", `${base}-setup.zip`)
await rm(stageRoot, { recursive: true, force: true })
await rm(zip, { force: true })
await mkdir(stage, { recursive: true })
await copyFile(vsix, path.join(stage, `${base}.vsix`))
for (const file of ["install.bat", "install.ps1"]) await copyFile(path.join("installer", file), path.join(stage, file))

// bsdtar ships with Windows 10+; -a picks the zip format from the extension.
// Use it explicitly: a GNU tar earlier on PATH (Git Bash) cannot write zip files.
const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "bsdtar"
const result = spawnSync(tar, ["-a", "-c", "-f", path.resolve(zip), "-C", stageRoot, base], { stdio: "inherit" })
await rm(stageRoot, { recursive: true, force: true })
if (result.status !== 0) process.exit(result.status ?? 1)
console.log(`Packaged ${zip}`)
