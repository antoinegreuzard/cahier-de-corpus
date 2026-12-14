import type { Database } from "./database.ts";

// Triggers run in the same SQLite transaction as the data they count, including
// deduplication, failed uploads, retention and restart cleanup. Never rescan all
// originals for each incoming file: that makes an initial transfer quadratic.
export function initializeStorageCounters(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS corpus_storage_usage (
    id INTEGER PRIMARY KEY CHECK(id=1), stored INTEGER NOT NULL CHECK(stored>=0),
    reserved INTEGER NOT NULL CHECK(reserved>=0));`);
  if (!db.prepare("SELECT 1 FROM corpus_storage_usage WHERE id=1").get())
    db.exec(`INSERT INTO corpus_storage_usage
      SELECT 1,coalesce((SELECT sum(bytes) FROM corpus_blobs),0),
        coalesce((SELECT sum(bytes) FROM corpus_blob_uploads),0);`);
  for (const [table, column] of [
    ["corpus_blobs", "stored"],
    ["corpus_blob_uploads", "reserved"],
  ])
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_usage_insert AFTER INSERT ON ${table}
        BEGIN UPDATE corpus_storage_usage SET ${column}=${column}+NEW.bytes WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS ${table}_usage_delete AFTER DELETE ON ${table}
        BEGIN UPDATE corpus_storage_usage SET ${column}=${column}-OLD.bytes WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS ${table}_usage_update AFTER UPDATE OF bytes ON ${table}
        BEGIN UPDATE corpus_storage_usage SET ${column}=${column}+NEW.bytes-OLD.bytes WHERE id=1; END;`);
}

export function corpusStorageBytes(db: Database) {
  const { stored, reserved } = corpusStorageUsage(db);
  return stored + reserved;
}

export function corpusStorageUsage(db: Database) {
  return db
    .prepare<{ stored: number; reserved: number }>(
      "SELECT stored,reserved FROM corpus_storage_usage WHERE id=1",
    )
    .get()!;
}

export function initializeProgressCounters(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS corpus_progress (
    run_id TEXT PRIMARY KEY, total INTEGER NOT NULL CHECK(total>=0),
    received INTEGER NOT NULL CHECK(received>=0 AND received<=total));
    CREATE INDEX IF NOT EXISTS corpus_missing ON corpus_entries(run_id,library_id) WHERE sha256 IS NULL;
    CREATE TRIGGER IF NOT EXISTS corpus_progress_insert AFTER INSERT ON corpus_entries
      BEGIN UPDATE corpus_progress SET total=total+1,received=received+(NEW.sha256 IS NOT NULL)
        WHERE run_id=NEW.run_id; END;
    CREATE TRIGGER IF NOT EXISTS corpus_progress_delete AFTER DELETE ON corpus_entries
      BEGIN UPDATE corpus_progress SET total=total-1,received=received-(OLD.sha256 IS NOT NULL)
        WHERE run_id=OLD.run_id; END;
    CREATE TRIGGER IF NOT EXISTS corpus_progress_update AFTER UPDATE OF sha256 ON corpus_entries
      WHEN OLD.sha256 IS NOT NEW.sha256
      BEGIN UPDATE corpus_progress SET received=received+(NEW.sha256 IS NOT NULL)-(OLD.sha256 IS NOT NULL)
        WHERE run_id=NEW.run_id; END;`);
}

export function corpusProgress(db: Database, runId: string) {
  const known = db
    .prepare<{ total: number; received: number }>(
      "SELECT total,received FROM corpus_progress WHERE run_id=?",
    )
    .get(runId);
  if (known) return known;
  // Existing staging sessions (including a fully uploaded, uncommitted corpus)
  // are counted exactly once on their first status read after this migration.
  const counts = db
    .prepare<{ total: number; received: number }>(
      "SELECT count(*) total,count(sha256) received FROM corpus_entries WHERE run_id=?",
    )
    .get(runId)!;
  db.prepare("INSERT INTO corpus_progress VALUES (?,?,?)").run(
    runId,
    counts.total,
    counts.received,
  );
  return counts;
}
