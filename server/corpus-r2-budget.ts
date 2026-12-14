import { requireCorpus } from "./corpus.ts";
import type { Database } from "./database.ts";

export const CORPUS_R2_PILOT_BYTES = 1024 ** 3;
export const CORPUS_R2_MAX_LIMITS = {
  bytes: 9_000_000_000,
  classA: 900_000,
  classB: 9_000_000,
};

const DAY = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 31;

export type CorpusR2Limits = {
  bytes: number;
  classA: number;
  classB: number;
  alertPercent?: number;
};

type Volume = { stored: number; reserved: number };
type Operations = { classA: number; classB: number };

function positiveInt(value: number, max: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

export function createCorpusR2Budget(
  db: Database,
  { bytes, classA, classB, alertPercent = 80 }: CorpusR2Limits,
  now: () => number = Date.now,
) {
  requireCorpus(
    positiveInt(bytes, CORPUS_R2_MAX_LIMITS.bytes) &&
      positiveInt(classA, CORPUS_R2_MAX_LIMITS.classA) &&
      positiveInt(classB, CORPUS_R2_MAX_LIMITS.classB) &&
      positiveInt(alertPercent, 99),
    "CORPUS_R2_INVALID_BUDGET",
  );

  db.exec(`CREATE TABLE IF NOT EXISTS corpus_r2_volume (
    id INTEGER PRIMARY KEY CHECK(id=1),
    stored INTEGER NOT NULL CHECK(stored>=0),
    reserved INTEGER NOT NULL CHECK(reserved>=0)
  );
  INSERT OR IGNORE INTO corpus_r2_volume VALUES (1,0,0);
  CREATE TABLE IF NOT EXISTS corpus_r2_allocations (
    object_key TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL CHECK(bytes>=0),
    state TEXT NOT NULL CHECK(state IN ('reserved','stored'))
  );
  CREATE TRIGGER IF NOT EXISTS corpus_r2_reserve AFTER INSERT ON corpus_r2_allocations
    BEGIN
      UPDATE corpus_r2_volume SET reserved=reserved+NEW.bytes WHERE id=1;
    END;
  CREATE TRIGGER IF NOT EXISTS corpus_r2_commit AFTER UPDATE OF state ON corpus_r2_allocations
    WHEN OLD.state='reserved' AND NEW.state='stored'
    BEGIN
      UPDATE corpus_r2_volume SET reserved=reserved-NEW.bytes, stored=stored+NEW.bytes WHERE id=1;
    END;
  CREATE TRIGGER IF NOT EXISTS corpus_r2_release AFTER DELETE ON corpus_r2_allocations
    BEGIN
      UPDATE corpus_r2_volume SET
        reserved=reserved-CASE WHEN OLD.state='reserved' THEN OLD.bytes ELSE 0 END,
        stored=stored-CASE WHEN OLD.state='stored' THEN OLD.bytes ELSE 0 END
      WHERE id=1;
    END;
  CREATE TABLE IF NOT EXISTS corpus_r2_operations (
    day TEXT PRIMARY KEY,
    class_a INTEGER NOT NULL CHECK(class_a>=0),
    class_b INTEGER NOT NULL CHECK(class_b>=0)
  );`);

  const volume = () =>
    db
      .prepare<Volume>(
        "SELECT stored,reserved FROM corpus_r2_volume WHERE id=1",
      )
      .get()!;
  const free = ({ stored, reserved }: Volume) =>
    Math.max(0, bytes - stored - reserved);
  const validSize = (size: number) =>
    requireCorpus(
      Number.isSafeInteger(size) && size >= 0,
      "CORPUS_R2_INVALID_SIZE",
    );
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  // Billing can start on any day of the month. Include the whole oldest UTC
  // day so a billing period of up to 31 days cannot intersect two allowances.
  const firstDay = (time: number) => day(time - LOOKBACK_DAYS * DAY);
  const usage = (first: string) =>
    db
      .prepare<Operations>(
        `SELECT coalesce(sum(class_a),0) classA, coalesce(sum(class_b),0) classB
       FROM corpus_r2_operations WHERE day>=?`,
      )
      .get(first)!;
  const alert = (used: number, limit: number) =>
    used * 100 >= limit * alertPercent;

  return {
    prepare(size: number) {
      validSize(size);
      requireCorpus(size <= free(volume()), "CORPUS_R2_STORAGE_BUDGET_REACHED");
    },
    reserve(objectKey: string, size: number) {
      validSize(size);
      // The guard and the reservation run in the same statement. Callers may
      // include it in the transaction that creates the multipart checkpoint.
      const allocated = db
        .prepare(
          `INSERT INTO corpus_r2_allocations
         SELECT ?,?,'reserved' FROM corpus_r2_volume WHERE id=1 AND stored+reserved<=?
         ON CONFLICT(object_key) DO NOTHING RETURNING object_key`,
        )
        .get(objectKey, size, bytes - size);
      if (allocated) return;
      requireCorpus(
        !db
          .prepare("SELECT 1 FROM corpus_r2_allocations WHERE object_key=?")
          .get(objectKey),
        "CORPUS_R2_ALLOCATION_CONFLICT",
      );
      requireCorpus(false, "CORPUS_R2_STORAGE_BUDGET_REACHED");
    },
    commit(objectKey: string) {
      requireCorpus(
        db
          .prepare(
            "UPDATE corpus_r2_allocations SET state='stored' WHERE object_key=? RETURNING object_key",
          )
          .get(objectKey),
        "CORPUS_R2_ALLOCATION_NOT_FOUND",
      );
    },
    // Keep an allocation after an uncertain abort or delete. A caller can
    // release it only after confirming the bytes did not reach R2 or are gone.
    release(objectKey: string) {
      db.prepare("DELETE FROM corpus_r2_allocations WHERE object_key=?").run(
        objectKey,
      );
    },
    charge(kind: "A" | "B", count = 1) {
      const isClassA = kind === "A";
      const limit = isClassA ? classA : classB;
      const code = isClassA
        ? "CORPUS_R2_CLASS_A_LIMIT_REACHED"
        : "CORPUS_R2_CLASS_B_LIMIT_REACHED";
      requireCorpus(positiveInt(count, limit), code);
      const column = isClassA ? "class_a" : "class_b";
      const time = now();
      // Billable failures and ambiguous responses also consume this allowance.
      // Persist it before invoking R2 and do not refund an attempted request.
      requireCorpus(
        db
          .prepare(
            `INSERT INTO corpus_r2_operations
           SELECT ?,?,? WHERE (SELECT coalesce(sum(${column}),0)
             FROM corpus_r2_operations WHERE day>=?)<=?
           ON CONFLICT(day) DO UPDATE SET ${column}=${column}+excluded.${column}
           RETURNING day`,
          )
          .get(
            day(time),
            isClassA ? count : 0,
            isClassA ? 0 : count,
            firstDay(time),
            limit - count,
          ),
        code,
      );
    },
    status() {
      const physical = volume();
      const from = firstDay(now());
      const counts = usage(from);
      return {
        storedBytes: physical.stored,
        reservedBytes: physical.reserved,
        freeBytes: free(physical),
        limits: { bytes, classA, classB, alertPercent },
        operations: { ...counts, from },
        alerts: {
          bytes: alert(physical.stored + physical.reserved, bytes),
          classA: alert(counts.classA, classA),
          classB: alert(counts.classB, classB),
        },
      };
    },
  };
}

export type CorpusR2Budget = ReturnType<typeof createCorpusR2Budget>;
