import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { privateFileBlobs } from "./node.ts";

export const PORTABLE_DATABASE = "cahier.sqlite";
export const PORTABLE_ORIGINALS = "originaux";
const attempts = 3;

function originals(path: string) {
  const db = new DatabaseSync(path);
  try {
    // Leave a single file: the copy must not depend on a WAL beside it.
    db.exec("PRAGMA journal_mode=DELETE");
    return db
      .prepare(
        `SELECT storage_key key,byte_count bytes FROM cahier_corpus_objects WHERE state='ready'
        UNION SELECT storage_key,bytes FROM cahier_note_versions`,
      )
      .all() as { key: string; bytes: number }[];
  } finally {
    db.close();
  }
}

/**
 * Copies the database, then each original it refers to. The instance may be
 * running: originals never change, but cleanup can remove one between the two
 * steps. A new database copy then gives a list that matches the files.
 */
export async function backupPortable(
  dataDir: string,
  destination: string,
  // Tests use this hook to change the instance between the two steps.
  copied: () => Promise<void> = async () => {},
) {
  const staging = `${destination}.partiel`;
  await mkdir(staging, { mode: 0o700 });
  try {
    const source = privateFileBlobs(join(dataDir, PORTABLE_ORIGINALS));
    const target = privateFileBlobs(join(staging, PORTABLE_ORIGINALS));
    const saved = new Set<string>();
    const database = join(staging, PORTABLE_DATABASE);
    for (let attempt = 1; ; attempt++) {
      await rm(database, { force: true });
      const live = new DatabaseSync(join(dataDir, PORTABLE_DATABASE), {
        readOnly: true,
      });
      try {
        await backup(live, database);
      } finally {
        live.close();
      }
      const expected = originals(database);
      await copied();
      const missing: string[] = [];
      for (const { key, bytes } of expected) {
        if (saved.has(key)) continue;
        const body = await source.open(key);
        if (!body) {
          missing.push(key);
          continue;
        }
        await target.write(key, body, bytes);
        saved.add(key);
      }
      if (!missing.length) {
        const kept = new Set(expected.map(({ key }) => key));
        for (const key of saved) if (!kept.has(key)) await target.remove(key);
        await rename(staging, destination);
        return { files: kept.size };
      }
      if (attempt === attempts)
        throw new Error(
          `Sauvegarde interrompue : ${missing.length} original(aux) introuvable(s) dans ${PORTABLE_ORIGINALS}.`,
        );
    }
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
