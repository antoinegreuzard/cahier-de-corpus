import type { Store } from "./archive.ts";
import { requireCorpus } from "./corpus.ts";
import { corpusStorageBytes, corpusStorageUsage } from "./corpus-counters.ts";
import {
  CORPUS_DATABASE_BUDGET,
  CORPUS_STORAGE_BUDGET,
} from "./corpus-limits.ts";
import {
  dailyQuotaReset,
  isDailyCorpusQuota,
  transferFailure,
} from "./transfer-failure.ts";
import type { CorpusStorageStatus } from "../shared/corpus.ts";

export { CORPUS_DATABASE_BUDGET, CORPUS_STORAGE_BUDGET };
const MAX_PURGE_CONTENTS = 32;
const MAX_PURGE_BYTES = 32 * 1024 ** 2;
const PASS_DELAY = 2000;
const NO_PINS: ReadonlySet<string> = new Set();

type Demand = { files: number; database: number };
type Job = {
  runId: string | null;
  required: Demand;
  nextAt: number | null;
  waiting: boolean;
  exhausted: boolean;
  quotaCode: string | null;
  targetDeficitBytes: number;
};
type Candidate = { key: string; upload_id: string; bytes: number };
const noDemand = { files: 0, database: 0 };
const freshJob: Job = {
  runId: null,
  required: noDemand,
  nextAt: null,
  waiting: false,
  exhausted: false,
  quotaCode: null,
  targetDeficitBytes: 0,
};

// A superseded run can no longer be published: it protects nothing by itself.
const purgeable = `
  FROM corpus_blobs b
  WHERE b.key NOT IN (SELECT value FROM json_each(?))
  AND NOT EXISTS (
    SELECT 1 FROM corpus_entries p JOIN corpus_runs pr ON pr.id=p.run_id
    WHERE p.sha256=substr(b.key,8) AND (
      p.run_id IN (?,?,?) OR pr.state IN ('staging','ready')
      OR (pr.state='published' AND NOT EXISTS (
        SELECT 1 FROM corpus_entries n JOIN corpus_runs nr ON nr.id=n.run_id
        JOIN corpus_blobs nb ON nb.key='sha256/'||n.sha256
        WHERE n.library_id=p.library_id AND nr.state='published'
          AND n.version>p.version AND n.sha256<>p.sha256
      ))
    )
  )`;

// Keep hashes and version metadata: pruning bytes must not erase provenance,
// allow conflicting source revisions, or reset a file's version counter.
export function createCorpusRetention(
  store: Store,
  databaseBytes: () => number,
  limits = {
    files: CORPUS_STORAGE_BUDGET,
    database: CORPUS_DATABASE_BUDGET,
  },
  {
    background = false,
    triggerPercent = 85,
    targetPercent = 75,
    databaseReserved = (): number => 0,
    protectR2Mirrors = false,
    protectReferenced = (): boolean => false,
    forecastExclusions = (): string[] | null => [],
  } = {},
) {
  if (!(
    0 < targetPercent &&
    targetPercent < triggerPercent &&
    triggerPercent <= 100
  )) {
    triggerPercent = 85;
    targetPercent = 75;
  }
  const db = store.db;
  const read = <T>(key: string, fallback: T): T =>
    JSON.parse(store.getSetting(key) ?? "null") ?? fallback;
  let job = background ? read("corpusCleanupJob", freshJob) : freshJob;
  const save = (next: Job) => {
    store.setSetting("corpusCleanupJob", JSON.stringify(next));
    job = next;
  };
  const filter = (pinned: ReadonlySet<string>) =>
    [
      JSON.stringify([...pinned]),
      store.getSetting("corpusHead"),
      store.getSetting("corpusPublished"),
      store.getSetting("corpusR2RollbackCandidate"),
    ] as const;
  const purgeCandidates = () =>
    purgeable +
    (protectReferenced()
      ? " AND NOT EXISTS (SELECT 1 FROM corpus_entries e WHERE e.sha256=substr(b.key,8))"
      : protectR2Mirrors
        ? " AND NOT EXISTS (SELECT 1 FROM corpus_r2_objects r WHERE r.key=b.key)"
        : "");
  const candidates = (pinned: ReadonlySet<string>, count: number) =>
    db
      .prepare<Candidate>(
        `SELECT b.key,b.upload_id,b.bytes ${purgeCandidates()}
       ORDER BY (SELECT min(r.created_at) FROM corpus_entries e
         JOIN corpus_runs r ON r.id=e.run_id WHERE e.sha256=substr(b.key,8)),b.key
       LIMIT ?`,
      )
      .all(...filter(pinned), count);
  const remaining = (runId: string | null) => {
    const excluded = forecastExclusions();
    return runId && excluded
      ? db
          .prepare<{ bytes: number }>(
            `SELECT coalesce(sum(CAST(json_extract(e.metadata,'$.bytes') AS INTEGER)),0) bytes
           FROM corpus_entries e JOIN corpus_runs r ON r.id=e.run_id
           WHERE e.run_id=? AND e.sha256 IS NULL AND r.state='staging' AND r.base IS ?
             AND e.library_id NOT IN (SELECT value FROM json_each(?))`,
          )
          .get(runId, store.getSetting("corpusHead"), JSON.stringify(excluded))!
          .bytes
      : 0;
  };
  const deficit = (demand: Demand) =>
    Math.max(
      0,
      corpusStorageBytes(db) + demand.files - limits.files,
      databaseBytes() +
        databaseReserved() +
        demand.database -
        limits.database +
        1,
    );
  const projected = (forecast: number, exact = 0) => {
    const { stored, reserved } = corpusStorageUsage(db);
    return stored + Math.max(reserved + exact, forecast);
  };
  const targetDeficit = (forecast: number, exact = 0) =>
    Math.max(
      0,
      projected(forecast, exact) -
        Math.floor((limits.files * targetPercent) / 100),
    );
  const hasDemand = () => job.required.files > 0 || job.required.database > 0;
  type Prune = NonNullable<CorpusStorageStatus["lastPrune"]>;
  const totals = () => read("corpusTotalPruned", { contents: 0, bytes: 0 });

  function progress(
    targetDeficitBytes = job.targetDeficitBytes,
  ): Omit<CorpusStorageStatus, "protectedBytes" | "recoverableBytes"> {
    const { stored, reserved } = corpusStorageUsage(db);
    const short = hasDemand() || job.exhausted ? deficit(job.required) : 0;
    return {
      fileBytes: stored + reserved,
      fileLimit: limits.files,
      storedBytes: stored,
      reservedBytes: reserved,
      freeBytes: Math.max(0, limits.files - stored - reserved),
      databaseBytes: databaseBytes(),
      databaseLimit: limits.database,
      lastPrune: read<Prune | null>("corpusLastPrune", null),
      totalPruned: totals(),
      cleanup: {
        state: job.quotaCode
          ? "daily-quota"
          : job.nextAt !== null || job.waiting
            ? "running"
            : job.exhausted && short
              ? "capacity"
              : "idle",
        deficitBytes: short,
        targetDeficitBytes,
        retryAt:
          job.nextAt === null ? null : new Date(job.nextAt).toISOString(),
        quotaCode: job.quotaCode,
      },
    };
  }

  function status(pinned: ReadonlySet<string> = NO_PINS): CorpusStorageStatus {
    const snapshot = progress(
      job.exhausted ? targetDeficit(remaining(job.runId)) : 0,
    );
    const recoverable = db
      .prepare<{ bytes: number }>(
        `SELECT coalesce(sum(b.bytes),0) bytes ${purgeCandidates()}`,
      )
      .get(...filter(pinned))!.bytes;
    return {
      ...snapshot,
      recoverableBytes: recoverable,
      protectedBytes: snapshot.storedBytes - recoverable,
    };
  }

  function deleteContents(candidate: Candidate, at: string) {
    db.prepare(
      "INSERT OR REPLACE INTO corpus_pruned_content VALUES (?,?,?)",
    ).run(candidate.key.slice(7), at, candidate.bytes);
    db.prepare("DELETE FROM corpus_blob_chunks WHERE upload_id=?").run(
      candidate.upload_id,
    );
    db.prepare("DELETE FROM corpus_blobs WHERE key=?").run(candidate.key);
  }

  function prune(
    pinned: ReadonlySet<string>,
    enough: () => boolean,
    now: number,
  ) {
    const eligible = candidates(pinned, MAX_PURGE_CONTENTS + 1);
    const pass = { at: new Date(now).toISOString(), contents: 0, bytes: 0 };
    const total = totals();
    for (const candidate of eligible.slice(0, MAX_PURGE_CONTENTS)) {
      if (pass.contents && pass.bytes + candidate.bytes > MAX_PURGE_BYTES)
        break;
      // The removal and its observable progress survive or roll back together.
      db.transaction(() => {
        deleteContents(candidate, pass.at);
        pass.contents++;
        pass.bytes += candidate.bytes;
        store.setSetting("corpusLastPrune", JSON.stringify(pass));
        store.setSetting(
          "corpusTotalPruned",
          JSON.stringify({
            contents: total.contents + pass.contents,
            bytes: total.bytes + pass.bytes,
          }),
        );
      });
      if (enough()) return false;
    }
    return eligible.length > pass.contents;
  }

  function anticipate(runId: string, now = Date.now()) {
    if (!background || job.runId === runId) return;
    const forecast = remaining(runId);
    const triggered =
      forecast > 0 &&
      projected(forecast) >= (limits.files * triggerPercent) / 100;
    save({
      ...freshJob,
      runId,
      quotaCode: job.quotaCode,
      nextAt:
        job.quotaCode || triggered ? (job.nextAt ?? now + PASS_DELAY) : null,
    });
  }

  function makeRoom(
    incomingBytes: number,
    databaseReserve = incomingBytes,
    pinned: ReadonlySet<string> = NO_PINS,
    now = Date.now(),
  ) {
    if (job.quotaCode && job.nextAt !== null && now < job.nextAt)
      requireCorpus(false, job.quotaCode);
    const required = { files: incomingBytes, database: databaseReserve };
    if (!deficit(required)) {
      if (
        hasDemand() &&
        incomingBytes === job.required.files &&
        databaseReserve === job.required.database
      )
        save({ ...job, required: noDemand });
      return;
    }
    if (!background) {
      const more = prune(pinned, () => !deficit(required), now);
      if (!deficit(required)) return;
      requireCorpus(!more, "CORPUS_RETENTION_RETRY_REQUIRED");
      requireCorpus(false, "CORPUS_STORAGE_BUDGET_REACHED");
    }

    const demand = {
      files: Math.max(incomingBytes, job.required.files),
      database: Math.max(databaseReserve, job.required.database),
    };
    if (
      job.nextAt === null &&
      !job.waiting &&
      job.exhausted &&
      !candidates(NO_PINS, 1).length &&
      !corpusStorageUsage(db).reserved
    ) {
      if (
        demand.files !== job.required.files ||
        demand.database !== job.required.database
      )
        save({ ...job, required: demand });
      requireCorpus(false, "CORPUS_STORAGE_BUDGET_REACHED");
    }
    const nextAt = job.quotaCode
      ? now + PASS_DELAY
      : (job.nextAt ?? now + PASS_DELAY);
    if (
      nextAt !== job.nextAt ||
      demand.files !== job.required.files ||
      demand.database !== job.required.database
    )
      save({
        ...job,
        required: demand,
        nextAt: job.waiting ? null : nextAt,
        exhausted: false,
        quotaCode: null,
        targetDeficitBytes: 0,
      });
    requireCorpus(false, "CORPUS_RETENTION_RETRY_REQUIRED");
  }

  function pauseForQuota(code: string, now = Date.now()) {
    if (!background || !isDailyCorpusQuota(code)) return;
    // A refusal at the very end of a pause must not add a day to it.
    if (job.quotaCode && job.nextAt !== null && job.nextAt > now) return;
    const paused = { ...job, quotaCode: code, nextAt: dailyQuotaReset(now) };
    try {
      save(paused);
    } catch (error) {
      // The provider may already reject even the checkpoint write. Keep the
      // previous durable job and move the live alarm past the quota reset.
      if (!isDailyCorpusQuota(transferFailure(error))) throw error;
      job = paused;
    }
  }

  function step(pinned: ReadonlySet<string> = NO_PINS, now = Date.now()) {
    if (job.nextAt === null || job.nextAt > now) return;
    try {
      const forecast = remaining(job.runId);
      const enough = () =>
        !deficit(job.required) &&
        (!forecast || !targetDeficit(forecast, job.required.files));
      const more = !enough() && prune(pinned, enough, now);
      const satisfied = enough();
      const waiting =
        !satisfied &&
        !more &&
        pinned.size > 0 &&
        (candidates(NO_PINS, 1).length > 0 ||
          corpusStorageUsage(db).reserved > 0);
      const exhausted = !satisfied && !more && !waiting;
      save({
        ...job,
        required: deficit(job.required) ? job.required : noDemand,
        nextAt: more ? now + PASS_DELAY : null,
        waiting,
        exhausted,
        quotaCode: null,
        targetDeficitBytes: exhausted ? targetDeficit(forecast) : 0,
      });
    } catch (error) {
      const code = transferFailure(error);
      if (!isDailyCorpusQuota(code)) throw error;
      pauseForQuota(code, now);
    }
  }

  function wake(now = Date.now()) {
    if (!job.waiting || job.quotaCode) return false;
    try {
      save({ ...job, waiting: false, nextAt: now + PASS_DELAY });
    } catch (error) {
      const code = transferFailure(error);
      if (!isDailyCorpusQuota(code)) throw error;
      pauseForQuota(code, now);
    }
    return true;
  }
  function removeRootArchives(pinned: ReadonlySet<string> = NO_PINS) {
    const candidates = db
      .prepare<{ key: string; upload_id: string; bytes: number }>(
        `
      SELECT b.key,b.upload_id,b.bytes FROM corpus_blobs b
      WHERE EXISTS (SELECT 1 FROM corpus_entries e WHERE e.sha256=substr(b.key,8)
        AND instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')
      AND NOT EXISTS (SELECT 1 FROM corpus_entries e WHERE e.sha256=substr(b.key,8)
        AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip'))`,
      )
      .all();
    requireCorpus(
      !candidates.some((b) => pinned.has(b.key)),
      "CORPUS_CONTENT_BUSY",
    );
    const at = new Date().toISOString();
    let bytes = 0;
    db.transaction(() => {
      for (const b of candidates) {
        deleteContents(b, at);
        bytes += b.bytes;
      }
      if (candidates.length)
        store.setSetting(
          "corpusRootArchivesRemoved",
          JSON.stringify({ at, contents: candidates.length, bytes }),
        );
    });
    return { at, contents: candidates.length, bytes };
  }
  return {
    anticipate,
    makeRoom,
    status,
    progress,
    step,
    wake,
    pauseForQuota,
    next: () => job.nextAt,
    quotaUntil: () => (job.quotaCode ? job.nextAt : null),
    removeRootArchives,
  };
}
