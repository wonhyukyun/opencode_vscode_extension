import * as fs from "node:fs"
import * as path from "node:path"

export const V1_BACKUP_NAME = "opencode.v1-backup.db"

/**
 * Copies the OpenCode 1.x database (with its WAL and shared-memory files) next to itself, unless a
 * backup is already there. OpenCode 2 migrates `opencode.db` in place and 1.x cannot open it again
 * afterwards, so this is the only way back to a 1.x engine with the old history.
 *
 * Returns the backup path when a copy was made, undefined when there was nothing to copy.
 */
export async function backupV1Database(dataDirectory: string): Promise<string | undefined> {
  const database = path.join(dataDirectory, "opencode.db")
  const backup = path.join(dataDirectory, V1_BACKUP_NAME)
  if (!fs.existsSync(database) || fs.existsSync(backup)) return undefined
  // The main file goes last, so a backup that exists is never missing its WAL.
  for (const suffix of ["-wal", "-shm", ""]) {
    if (fs.existsSync(database + suffix)) await fs.promises.copyFile(database + suffix, backup + suffix)
  }
  return backup
}

/** Where OpenCode keeps its data: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`. */
export function engineDataDirectory(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "opencode")
}
