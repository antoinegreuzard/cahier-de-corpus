import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Creates a database file only its owner can read, whatever the directory and
 * the process defaults. SQLite gives the same rights to its -wal and -shm files.
 */
export function createPrivateFile(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
}
