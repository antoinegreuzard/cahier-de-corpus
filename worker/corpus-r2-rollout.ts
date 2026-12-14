import { z } from "zod";
import type { Store } from "../server/archive.ts";
import { blobKey } from "../server/corpus-blobs.ts";
import { requireCorpus } from "../server/corpus.ts";
import {
  CORPUS_R2_MAX_LIMITS,
  CORPUS_R2_PILOT_BYTES,
  createCorpusR2Budget,
} from "../server/corpus-r2-budget.ts";
import type { WritableCorpusBlobs } from "../server/corpus-storage.ts";
import { transferFailure } from "../server/transfer-failure.ts";
import { createCorpusR2Blobs } from "./corpus-r2.ts";
import { createCorpusR2Priority } from "./corpus-r2-priority.ts";
import { createCorpusR2PublishedVerification } from "./corpus-r2-published-verification.ts";

const dimensions = z.object({
  bytes: z.number().int().nonnegative(),
  classA: z.number().int().nonnegative(),
  classB: z.number().int().nonnegative(),
});
const libraryFileId = z.string().regex(/^libfile_[a-zA-Z0-9]+$/);
const configuration = z
  .object({
    phase: z.enum(["pilot", "migration", "read-only"]),
    pilotFileIds: z
      .array(libraryFileId)
      .length(2)
      .refine((ids) => new Set(ids).size === 2),
    pilotUploadFileId: libraryFileId.optional(),
    publishedFirst: z.boolean().default(false),
    limits: dimensions.extend({
      alertPercent: z.number().int().min(1).max(99).optional(),
    }),
    accountUsage: dimensions.extend({
      reviewedAt: z.string().datetime({ offset: true }),
    }),
  })
  .strict();

function readConfig(raw: string) {
  const {
    phase,
    pilotFileIds,
    pilotUploadFileId,
    publishedFirst,
    limits,
    accountUsage,
  } = configuration.parse(JSON.parse(raw));
  requireCorpus(
    Date.parse(accountUsage.reviewedAt) <= Date.now() &&
      (["bytes", "classA", "classB"] as const).every(
        (key) =>
          limits[key] > 0 &&
          limits[key] + accountUsage[key] <= CORPUS_R2_MAX_LIMITS[key],
      ) &&
      (phase !== "pilot" || limits.bytes <= CORPUS_R2_PILOT_BYTES),
    "CORPUS_R2_INVALID_BUDGET",
  );
  return { phase, pilotFileIds, pilotUploadFileId, publishedFirst, limits };
}

const eligible = `
  FROM corpus_entries e
  LEFT JOIN corpus_pruned_content p ON p.sha256=e.sha256
  WHERE e.sha256 IS NOT NULL AND p.sha256 IS NULL
    AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')`;
const inventory = `
  WITH contents AS (
    SELECT 'sha256/'||e.sha256 key, min(json_extract(e.metadata,'$.bytes')) bytes,
      max(json_extract(e.metadata,'$.bytes')) max_bytes
    ${eligible} GROUP BY e.sha256
  )
  SELECT c.key,c.bytes,
    (r.key IS NOT NULL AND r.bytes=c.bytes AND c.bytes=c.max_bytes) verified,
    (s.key IS NOT NULL AND s.bytes=c.bytes AND c.bytes=c.max_bytes) local
  FROM contents c
  LEFT JOIN corpus_blobs s ON s.key=c.key
  LEFT JOIN corpus_r2_objects r ON r.key=c.key`;
type Inventory = {
  contents: number;
  verified: number;
  remaining: number;
  unavailable: number;
  bytesToCopy: number;
};

const migrationBatchSize = 25;
const migrationBatchBytes = 64 * 1024 * 1024;
const migrationRunWindow = 20 * 60 * 1000;
const publishedRunSpacing = 5 * 60 * 1000;
const migrationBatchTime = 45 * 1000;
export const CORPUS_R2_BATCHES_PER_RUN = 12;
const publishedReadRun = "corpusR2PublishedReadRun";

export function createCorpusR2Rollout(
  store: Store,
  sqlite: WritableCorpusBlobs,
  bucket: R2Bucket | undefined,
  raw: string | undefined,
  onCleanup: () => void,
) {
  if (!bucket && !raw) return null;
  requireCorpus(bucket && raw, "CORPUS_R2_CONFIGURATION_REQUIRED");
  const { phase, pilotFileIds, pilotUploadFileId, publishedFirst, limits } =
    readConfig(raw);
  const pilotUploads =
    phase === "pilot" && pilotUploadFileId
      ? [...pilotFileIds, pilotUploadFileId]
      : pilotFileIds;
  const db = store.db;
  db.exec(`CREATE INDEX IF NOT EXISTS corpus_r2_release_blobs
    ON corpus_entries(run_id,sha256) WHERE sha256 IS NOT NULL;`);
  const budget = createCorpusR2Budget(db, limits);
  const r2 = createCorpusR2Blobs(db, bucket, budget, { onCleanup });
  const priority = createCorpusR2Priority(store);
  const publishedVerification = createCorpusR2PublishedVerification(store, r2);
  const published = () => store.getSetting("corpusPublished");
  const preference = () =>
    store.getSetting("corpusR2ReadPreference") === "r2" ? "r2" : "sqlite";
  const prioritizing = () =>
    publishedFirst &&
    phase === "migration" &&
    !store.getSetting(publishedReadRun);
  const publishedOnR2 = (runId: string | null | undefined) =>
    Boolean(
      runId &&
      runId === published() &&
      runId === store.getSetting(publishedReadRun),
    );
  const rollbackRunId = () => store.getSetting("corpusR2RollbackCandidate");
  const sqliteComplete = (id: string) =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM corpus_runs r WHERE r.id=? AND r.state='published'
     AND NOT EXISTS (
       SELECT 1 FROM corpus_entries e LEFT JOIN corpus_blobs s ON s.key='sha256/'||e.sha256
       WHERE e.run_id=r.id AND (s.key IS NULL OR s.bytes<>json_extract(e.metadata,'$.bytes'))
     )`,
        )
        .get(id),
    );
  const previous = published();
  if (
    phase === "pilot" &&
    !rollbackRunId() &&
    previous &&
    sqliteComplete(previous)
  )
    store.setSetting("corpusR2RollbackCandidate", previous);

  function publishedPilot() {
    return (
      db
        .prepare<{ count: number }>(
          `SELECT count(*) count
       FROM corpus_entries e JOIN corpus_r2_objects r
       ON r.key='sha256/'||e.sha256 AND r.bytes=json_extract(e.metadata,'$.bytes')
       WHERE e.run_id=? AND e.library_id IN (?,?)`,
        )
        .get(published(), ...pilotFileIds)!.count === pilotFileIds.length
    );
  }

  const pilotIdentity = JSON.stringify([...pilotFileIds].sort());
  if (
    phase === "migration" &&
    store.getSetting("corpusR2PilotConfirmed") !== pilotIdentity &&
    publishedPilot()
  )
    store.setSetting("corpusR2PilotConfirmed", pilotIdentity);

  function pilotReady() {
    return (
      store.getSetting("corpusR2PilotConfirmed") === pilotIdentity ||
      publishedPilot()
    );
  }

  function migrating() {
    return phase === "migration" && pilotReady();
  }

  function snapshot() {
    const totals = db
      .prepare<Inventory>(
        `SELECT count(*) contents, coalesce(sum(verified),0) verified,
       coalesce(sum(NOT verified),0) remaining,
       coalesce(sum(NOT verified AND NOT local),0) unavailable,
       coalesce(sum(CASE WHEN local AND NOT verified THEN bytes ELSE 0 END),0) bytesToCopy
       FROM (${inventory})`,
      )
      .get()!;
    const release = published();
    return {
      phase,
      pilotReady: pilotReady(),
      readPreference: preference(),
      publishedReadPreference: publishedOnR2(release) ? "r2" : preference(),
      ...(publishedFirst && release
        ? {
            publishedMigration: {
              runId: release,
              inventory: priority.inventory(release),
              downloads: publishedVerification.status(release),
            },
          }
        : {}),
      rollbackRunId: rollbackRunId(),
      publicationPaused: !!store.getSetting("corpusPublicationPaused"),
      inventory: totals,
      budget: budget.status(),
    };
  }

  let copying = false;
  let batching = false;
  type CopyLocation = { key: string; bytes: number };
  const migrationCursor = "corpusR2MigrationCursor";
  const migrationCandidate = db.prepare<CopyLocation>(
    `SELECT s.key,s.bytes FROM corpus_blobs s
     WHERE s.key>? AND substr(s.key,1,7)='sha256/'
       AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=substr(s.key,8))
       AND NOT EXISTS (SELECT 1 FROM corpus_r2_objects r WHERE r.key=s.key AND r.bytes=s.bytes)
       AND s.bytes=(
         SELECT min(json_extract(e.metadata,'$.bytes')) FROM corpus_entries e
         WHERE e.sha256=substr(s.key,8)
           AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')
         HAVING min(json_extract(e.metadata,'$.bytes'))=max(json_extract(e.metadata,'$.bytes'))
       )
     ORDER BY s.key LIMIT 1`,
  );
  function nextMigrationCandidate() {
    // Seek by blob key and reconcile metadata only for the current hash.
    // A newly eligible key may sort before the saved position.
    const after = store.getSetting(migrationCursor) ?? "";
    return (
      migrationCandidate.get(after) ??
      (after ? migrationCandidate.get("") : undefined)
    );
  }

  async function copy(release?: string) {
    requireCorpus(phase === "pilot" || migrating(), "CORPUS_R2_PILOT_REQUIRED");
    requireCorpus(!copying, "CORPUS_R2_COPY_IN_PROGRESS");
    const location =
      phase === "pilot"
        ? db
            .prepare<CopyLocation>(
              `SELECT s.key,s.bytes FROM corpus_entries e
               JOIN corpus_blobs s ON s.key='sha256/'||e.sha256
                 AND s.bytes=json_extract(e.metadata,'$.bytes')
               WHERE e.run_id=? AND e.library_id IN (?,?)
                 AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')
                 AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=e.sha256)
                 AND NOT EXISTS (SELECT 1 FROM corpus_r2_objects r WHERE r.key=s.key AND r.bytes=s.bytes)
               ORDER BY s.key LIMIT 1`,
            )
            .get(published(), ...pilotFileIds)
        : release
          ? priority.candidate(release)
          : nextMigrationCandidate();
    if (!location) return { copied: false } as const;
    copying = true;
    try {
      const original = await sqlite.get(location.key);
      try {
        requireCorpus(
          original && original.size === location.bytes,
          "ORIGINAL_UNAVAILABLE",
        );
        await r2.put(
          location.key,
          original.body,
          location.bytes,
          phase === "migration"
            ? () => {
                if (release) priority.remember(release, location.key);
                else store.setSetting(migrationCursor, location.key);
              }
            : undefined,
        );
      } finally {
        await original?.body.cancel().catch(() => {});
      }
      return {
        copied: true,
        bytes: location.bytes,
        sha256: location.key.slice(7),
      } as const;
    } finally {
      copying = false;
    }
  }

  async function copyBatch(run: string, index = 1) {
    let copied = 0;
    let bytes = 0;
    const paused = (reason: string) => ({
      status: "paused",
      copied,
      bytes,
      reason,
    });
    if (batching || copying) return paused("CORPUS_R2_COPY_IN_PROGRESS");
    const started = Date.now();
    batching = true;
    try {
      if (!migrating() || preference() !== "sqlite")
        return paused("CORPUS_R2_MIGRATION_NOT_READY");
      const release = prioritizing() ? published() : null;
      if (prioritizing() && !release)
        return paused("CORPUS_R2_MIGRATION_NOT_READY");
      if (
        !Number.isInteger(index) ||
        index < 1 ||
        index > CORPUS_R2_BATCHES_PER_RUN
      )
        return paused("CORPUS_R2_BATCH_SEQUENCE");
      const lastRun = "corpusR2MigrationBatchRun";
      const lastStarted = "corpusR2MigrationBatchStarted";
      const lastIndex = "corpusR2MigrationBatchIndex";
      const sameRun = store.getSetting(lastRun) === run;
      const elapsed = started - Number(store.getSetting(lastStarted));
      if (sameRun) {
        // Existing receipts predate the ordinal and represent the first lot.
        const previousIndex = Number(store.getSetting(lastIndex) ?? "1");
        if (index <= previousIndex)
          return { status: "duplicate", copied, bytes };
        if (index !== previousIndex + 1 || elapsed >= migrationRunWindow)
          return paused("CORPUS_R2_BATCH_SEQUENCE");
      } else {
        if (index !== 1) return paused("CORPUS_R2_BATCH_SEQUENCE");
        if (elapsed < (release ? publishedRunSpacing : migrationRunWindow))
          return paused("CORPUS_R2_BATCH_COOLDOWN");
      }
      db.transaction(() => {
        if (!sameRun) {
          store.setSetting(lastRun, run);
          store.setSetting(lastStarted, String(started));
        }
        store.setSetting(lastIndex, String(index));
      });
      while (copied < migrationBatchSize && bytes < migrationBatchBytes) {
        if (release && published() !== release)
          return paused("CORPUS_R2_PUBLISHED_CHANGED");
        const result = await copy(release ?? undefined);
        if (!result.copied) {
          if (release) {
            if (copied) break;
            const inventory = priority.inventory(release);
            if (
              !inventory.contents ||
              inventory.remaining ||
              inventory.unavailable
            )
              return {
                ...paused("CORPUS_R2_PUBLISHED_INCOMPLETE"),
                remaining: inventory.remaining,
                unavailable: inventory.unavailable,
              };
            const downloads = await publishedVerification.verify(release);
            if (published() !== release)
              return paused("CORPUS_R2_PUBLISHED_CHANGED");
            return {
              status: downloads.complete
                ? "published-ready"
                : "verifying-published",
              copied,
              bytes,
              verified: inventory.verified,
              downloads: downloads.checked,
            };
          }
          const { inventory } = snapshot();
          if (inventory.remaining || inventory.unavailable)
            return {
              ...paused("CORPUS_R2_MIGRATION_INCOMPLETE"),
              remaining: inventory.remaining,
              unavailable: inventory.unavailable,
            };
          return {
            status: "exhausted",
            copied,
            bytes,
            verified: inventory.verified,
          };
        }
        copied++;
        bytes += result.bytes;
        if (Date.now() - started >= migrationBatchTime) break;
      }
      return { status: "copied", copied, bytes };
    } catch (error) {
      return paused(transferFailure(error, "CORPUS_R2_COPY_FAILED"));
    } finally {
      batching = false;
    }
  }

  async function execute(action: unknown, runId: unknown) {
    if (action === "copy") {
      requireCorpus(!batching, "CORPUS_R2_COPY_IN_PROGRESS");
      const release = prioritizing() ? published() : null;
      requireCorpus(
        !prioritizing() || release,
        "CORPUS_R2_MIGRATION_NOT_READY",
      );
      return copy(release ?? undefined);
    }
    if (action === "cutover-published") {
      requireCorpus(
        publishedFirst &&
          migrating() &&
          preference() === "sqlite" &&
          !store.getSetting("corpusPublicationPaused") &&
          typeof runId === "string" &&
          !!runId &&
          runId === published(),
        "CORPUS_R2_PUBLISHED_CHANGED",
      );
      requireCorpus(!batching && !copying, "CORPUS_R2_COPY_IN_PROGRESS");
      const inventory = priority.inventory(runId);
      const downloads = publishedVerification.status(runId);
      requireCorpus(
        inventory.contents > 0 &&
          inventory.remaining === 0 &&
          inventory.unavailable === 0 &&
          downloads.complete &&
          downloads.checked === inventory.contents,
        "CORPUS_R2_VERIFICATION_PENDING",
      );
      store.setSetting(publishedReadRun, runId);
    } else if (action === "cutover") {
      requireCorpus(migrating(), "CORPUS_R2_PILOT_REQUIRED");
      requireCorpus(
        !batching && !copying && snapshot().inventory.remaining === 0,
        "CORPUS_R2_MIGRATION_INCOMPLETE",
      );
      store.setSetting("corpusR2ReadPreference", "r2");
    } else if (action === "prefer-sqlite") {
      db.transaction(() => {
        store.setSetting("corpusR2ReadPreference", "sqlite");
        store.setSetting(publishedReadRun, "");
      });
    } else if (action === "rollback-publication") {
      requireCorpus(
        typeof runId === "string" &&
          runId === rollbackRunId() &&
          sqliteComplete(runId),
        "CORPUS_R2_NO_SQLITE_ROLLBACK",
      );
      db.transaction(() => {
        if (!store.getSetting("corpusPublicationPaused"))
          store.setSetting("corpusR2BeforeRollback", published() ?? "");
        store.setSetting("corpusR2ReadPreference", "sqlite");
        store.setSetting(publishedReadRun, "");
        store.setSetting("corpusPublicationPaused", "r2");
        store.setSetting("corpusPublished", runId);
      });
    } else if (action === "resume-publication") {
      const latest = store.getSetting("corpusR2BeforeRollback");
      if (latest)
        requireCorpus(
          await checkAvailability(latest),
          "CORPUS_R2_VERIFICATION_PENDING",
        );
      db.transaction(() => {
        if (latest && store.getSetting("corpusPublicationPaused"))
          store.setSetting("corpusPublished", latest);
        store.setSetting("corpusR2BeforeRollback", "");
        store.setSetting("corpusPublicationPaused", "");
      });
    } else requireCorpus(false, "INVALID_CORPUS_R2_ACTION");
    return snapshot();
  }

  let verifying = false;
  async function checkAvailability(runId: string) {
    if (verifying) return false;
    verifying = true;
    try {
      return await verifyNext(runId);
    } finally {
      verifying = false;
    }
  }

  async function verifyNext(runId: string) {
    // The uploads already verified every stored SHA-256. Before promoting a
    // snapshot, check its R2-only originals in bounded, resumable pages.
    const saved = store.getSetting("corpusR2ReleaseCheck");
    const checkpoint = saved
      ? (JSON.parse(saved) as { runId: string; after: string })
      : null;
    const after = checkpoint?.runId === runId ? checkpoint.after : "";
    const pageSize = 16;
    const objects = db
      .prepare<{ sha256: string; bytes: number }>(
        `SELECT e.sha256,r.bytes
       FROM corpus_entries e JOIN corpus_r2_objects r ON r.key='sha256/'||e.sha256
         WHERE e.run_id=? AND e.sha256>? AND NOT EXISTS (SELECT 1 FROM corpus_blobs s WHERE s.key=r.key)
         GROUP BY e.sha256 ORDER BY e.sha256 LIMIT ?`,
      )
      .all(runId, after, pageSize + 1);
    const page = objects.slice(0, pageSize);
    for (const { sha256, bytes } of page) {
      const original = await r2.get(blobKey(sha256), {
        offset: 0,
        length: Math.min(bytes, 1),
      });
      requireCorpus(original, "CORPUS_R2_READ_FAILED");
      await original.body.cancel();
    }
    if (objects.length > pageSize) {
      store.setSetting(
        "corpusR2ReleaseCheck",
        JSON.stringify({ runId, after: page.at(-1)!.sha256 }),
      );
      return false;
    }
    if (checkpoint) store.setSetting("corpusR2ReleaseCheck", "");
    return true;
  }

  return {
    snapshot,
    execute,
    copyBatch,
    nextCleanup: r2.nextCleanup,
    cleanup: r2.cleanup,
    has: r2.has,
    preserveSqliteInventory: () => phase === "migration",
    sqliteForecastExclusions: () =>
      migrating() ? null : phase === "read-only" ? [] : pilotUploads,
    writer(libraryId: string, key: string) {
      return (phase !== "read-only" &&
        (pilotUploads.includes(libraryId) || migrating())) ||
        r2.has(key)
        ? r2
        : sqlite;
    },
    async get(
      key: string,
      range?: { offset: number; length: number },
      snapshot?: string,
    ) {
      if ((preference() === "r2" || publishedOnR2(snapshot)) && r2.has(key)) {
        try {
          return await r2.get(key, range);
        } catch (error) {
          const fallback = await sqlite.get(key, range);
          if (fallback) return fallback;
          throw error;
        }
      }
      return (await sqlite.get(key, range)) ?? r2.get(key, range);
    },
    checkAvailability,
  };
}

export type CorpusR2Rollout = NonNullable<
  ReturnType<typeof createCorpusR2Rollout>
>;
