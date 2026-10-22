import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import { V1_BACKUP_NAME, backupV1Database, engineDataDirectory } from "../src/v1Backup"

function directory(): string {
  return mkdtempSync(path.join(tmpdir(), "opencode-v1-backup-"))
}

describe("v1 database backup", () => {
  it("copies the database with its WAL and shared-memory files once", async () => {
    const dir = directory()
    try {
      for (const suffix of ["", "-wal", "-shm"]) writeFileSync(path.join(dir, `opencode.db${suffix}`), `v1${suffix}`)
      const backup = await backupV1Database(dir)
      assert.equal(backup, path.join(dir, V1_BACKUP_NAME))
      for (const suffix of ["", "-wal", "-shm"]) assert.equal(readFileSync(`${backup}${suffix}`, "utf8"), `v1${suffix}`)
      writeFileSync(path.join(dir, "opencode.db"), "migrated")
      assert.equal(await backupV1Database(dir), undefined, "an existing backup is never overwritten")
      assert.equal(readFileSync(backup!, "utf8"), "v1")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("does nothing without a database", async () => {
    const dir = directory()
    try {
      assert.equal(await backupV1Database(dir), undefined)
      assert.equal(existsSync(path.join(dir, V1_BACKUP_NAME)), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("finds the data directory the way the engine does", () => {
    assert.equal(engineDataDirectory({ XDG_DATA_HOME: "/xdg" }, "/home/u"), path.join("/xdg", "opencode"))
    assert.equal(engineDataDirectory({}, "/home/u"), path.join("/home/u", ".local", "share", "opencode"))
  })
})
