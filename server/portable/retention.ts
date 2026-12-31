import { randomUUID } from "node:crypto";
import type { CorpusStorageStatus } from "../../shared/corpus.ts";
import { CorpusError, requireCorpus } from "../corpus.ts";
import { CORPUS_STORAGE_BUDGET } from "../corpus-limits.ts";
import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import type { PortableBlobStore } from "./blobs.ts";
import { lockedSetting, setSetting, setting } from "./schema.ts";

const batchSize = 32;
const batchBytes = 32 * 1024 ** 2;
const writeLeaseMs = 60 * 60 * 1000;
const readLeaseMs = 60 * 60 * 1000;
const deletionLeaseMs = 60 * 1000;
const demandMs = 10 * 60 * 1000;
const failedRunMs = 7 * 24 * 60 * 60 * 1000;
const after = (date: Date, ms: number) =>
  new Date(date.getTime() + ms).toISOString();
const lock = (tx: SqlExecutor) => lockedSetting(tx, "storageReady");

type Stored = {
  storage_key: string;
  byte_count: number;
  state: "ready" | "reserved" | "deleting";
};
type Demand = { bytes: number; until: string };
export type FailedRun = {
  id: string;
  until: string;
  /** How far the following run has taken over these copies. */
  reuse?: { run: string; after: string; complete: boolean };
};
export class CorpusStorageRetry extends CorpusError {
  readonly bytes: number;
  readonly retryAt: string;

  constructor(bytes: number, retryAt: string) {
    super("CORPUS_RETENTION_RETRY_REQUIRED");
    this.bytes = bytes;
    this.retryAt = retryAt;
  }
}
type Pruned = NonNullable<CorpusStorageStatus["lastPrune"]>;
const notPinned = `NOT EXISTS (SELECT 1 FROM cahier_corpus_pins pin
  WHERE pin.storage_key=o.storage_key AND pin.expires_at>?)`;
const unused = `NOT EXISTS (
  SELECT 1 FROM cahier_entries used JOIN cahier_runs ur ON ur.id=used.run_id
  WHERE used.storage_key=o.storage_key AND (
    ur.stage IN ('ready','published') OR ur.id=? OR (ur.id=? AND ur.stage IN ('queued','staging','sealing'))
  )
) AND NOT EXISTS (
  SELECT 1 FROM cahier_parts part JOIN cahier_runs tr ON tr.id=part.run_id
  JOIN cahier_entries entry ON entry.run_id=part.run_id AND entry.file_id=part.file_id
  WHERE part.storage_key=o.storage_key AND tr.id=? AND tr.stage IN ('staging','sealing')
    AND entry.content_hash IS NULL
)`;
// Copies of the same version are ordered by snapshot so a cleanup batch
// cannot select the last available original for that file.
const unprotected = `NOT EXISTS (
  SELECT 1 FROM cahier_entries retained JOIN cahier_runs rr ON rr.id=retained.run_id
  WHERE retained.storage_key=o.storage_key AND (
    rr.id IN (?,?,?) OR rr.stage='ready' OR (rr.stage='published' AND NOT EXISTS (
      SELECT 1 FROM cahier_entries newer JOIN cahier_runs nr ON nr.id=newer.run_id
      JOIN cahier_corpus_objects available ON available.storage_key=newer.storage_key
      WHERE newer.file_id=retained.file_id AND newer.storage_key<>retained.storage_key
        AND nr.stage='published' AND available.state='ready' AND (
          newer.version_no>retained.version_no OR (
            newer.version_no=retained.version_no AND newer.content_hash=retained.content_hash AND (
              nr.created_at>rr.created_at OR (nr.created_at=rr.created_at AND nr.id>rr.id)
            )
          )
        )
    ))
  )
) AND NOT EXISTS (
  SELECT 1 FROM cahier_parts part JOIN cahier_runs tr ON tr.id=part.run_id
  JOIN cahier_entries entry ON entry.run_id=part.run_id AND entry.file_id=part.file_id
  WHERE part.storage_key=o.storage_key AND tr.id=? AND tr.stage IN ('staging','sealing')
    AND entry.content_hash IS NULL
)`;

export function portableRetention(
  db: SqlDatabase,
  blobs: PortableBlobStore,
  {
    fileLimit = CORPUS_STORAGE_BUDGET,
    clock = () => new Date(),
  }: { fileLimit?: number; clock?: () => Date } = {},
) {
  if (!Number.isSafeInteger(fileLimit) || fileLimit <= 0)
    throw new Error("CAHIER_CORPUS_STORAGE_LIMIT_INVALID");

  async function initialize() {
    await db.transaction(async (tx) => {
      if (!(await lock(tx))) {
        // Earlier portable installations have references but no storage ledger.
        await tx.execute(`INSERT INTO cahier_corpus_objects(storage_key,byte_count,state,created_at)
        SELECT object.storage_key,MAX(object.byte_count),'ready',MIN(object.created_at) FROM (
          SELECT e.storage_key,e.byte_count,r.created_at FROM cahier_entries e
          JOIN cahier_runs r ON r.id=e.run_id WHERE e.storage_key IS NOT NULL AND e.byte_count IS NOT NULL
          UNION ALL
          SELECT p.storage_key,p.byte_count,r.created_at FROM cahier_parts p JOIN cahier_runs r ON r.id=p.run_id
        ) object GROUP BY object.storage_key`);
        await setSetting(tx, "storageReady", "1");
        await setSetting(tx, "storageDirty", "1");
      }
      if (
        !(await tx.query("SELECT id FROM cahier_corpus_usage WHERE id=1"))
          .length
      )
        await tx.execute(`INSERT INTO cahier_corpus_usage(id,stored,reserved)
          SELECT 1,COALESCE(SUM(CASE WHEN state='reserved' THEN 0 ELSE byte_count END),0),
            COALESCE(SUM(CASE WHEN state='reserved' THEN byte_count ELSE 0 END),0) FROM cahier_corpus_objects`);
    });
  }

  async function markDirty(tx: SqlExecutor) {
    await lock(tx);
    await setSetting(tx, "storageDirty", "1");
  }

  async function failedRun(tx: SqlExecutor = db) {
    return JSON.parse(
      (await setting(tx, "failedRun")) || "null",
    ) as FailedRun | null;
  }

  // The next run can reuse what a failed one received, unless space runs out
  // or no run succeeds in time.
  async function keepFailed(tx: SqlExecutor, id: string, now: Date) {
    await lock(tx);
    const kept = await failedRun(tx);
    // This run had not taken over all the copies of the previous one.
    if (kept && (kept.reuse?.run !== id || !kept.reuse.complete)) return;
    await setSetting(
      tx,
      "failedRun",
      JSON.stringify({
        id,
        until: after(now, failedRunMs),
      } satisfies FailedRun),
    );
  }

  async function releaseFailed(tx: SqlExecutor) {
    if (!(await failedRun(tx))) return;
    await lock(tx);
    await setSetting(tx, "failedRun", "");
    await setSetting(tx, "storageDirty", "1");
  }

  async function usage(tx: SqlExecutor) {
    const [row] = await tx.query<{ stored: number; reserved: number }>(
      "SELECT stored,reserved FROM cahier_corpus_usage WHERE id=1",
    );
    return { stored: Number(row.stored), reserved: Number(row.reserved) };
  }

  async function account(tx: SqlExecutor, stored: number, reserved: number) {
    await tx.execute(
      "UPDATE cahier_corpus_usage SET stored=stored+?,reserved=reserved+? WHERE id=1",
      [stored, reserved],
    );
  }

  /** Whether an original can be stored without removing another one. */
  async function fits(bytes: number) {
    const { stored, reserved } = await usage(db);
    return stored + reserved + bytes <= fileLimit;
  }

  async function demand(tx: SqlExecutor, now: Date) {
    const previous = JSON.parse(
      (await setting(tx, "storageDemand")) || "null",
    ) as Demand | null;
    return previous && previous.until > now.toISOString() ? previous : null;
  }

  async function pressureAt(now: Date, requested: number, extendingKey = "") {
    const { stored, reserved } = await usage(db);
    const deficit = stored + reserved + requested - fileLimit;
    const at = now.toISOString();
    if (deficit <= 0) return at;
    const active = await setting(db, "active");
    // A scheduled maintenance pass does not imply reclaimable space. Count
    // only existing releases or objects retention could remove after a pin.
    const [recoverable] = await db.query<{ bytes: number; due: string | null }>(
      `SELECT COALESCE(SUM(o.byte_count),0) bytes,
        MIN(CASE WHEN o.state='ready' THEN COALESCE((
          SELECT MAX(pin.expires_at) FROM cahier_corpus_pins pin
          WHERE pin.storage_key=o.storage_key AND pin.expires_at>?
        ),?) ELSE o.until_at END) due
        FROM cahier_corpus_objects o WHERE o.storage_key<>?
          AND (o.state IN ('reserved','deleting') OR (o.state='ready' AND ${unprotected}))`,
      [
        at,
        at,
        extendingKey,
        active,
        await setting(db, "head"),
        await setting(db, "published"),
        active,
      ],
    );
    return Number(recoverable.bytes) >= deficit ? recoverable.due : null;
  }

  async function destructiveCandidates(
    tx: SqlExecutor,
    now: Date,
    desired: number,
    stored: number,
    limit: number,
  ) {
    const active = await setting(tx, "active");
    const at = now.toISOString();
    const garbage = (kept: string) =>
      tx.query<Stored>(
        `SELECT o.storage_key,o.byte_count,o.state FROM cahier_corpus_objects o
         WHERE ${notPinned} AND ((o.state IN ('reserved','deleting') AND o.until_at<=?)
          OR (o.state='ready' AND ${unused}))
         ORDER BY o.created_at,o.storage_key LIMIT ?`,
        [at, at, kept, active, active, limit],
      );
    const kept = (await failedRun(tx))?.id || "";
    const removable = await garbage(kept);
    if (removable.length || desired + stored <= fileLimit) return removable;
    // Copies kept for a later run give way before the published history.
    const abandoned = kept ? await garbage("") : [];
    if (abandoned.length) return abandoned;
    return tx.query<Stored>(
      `SELECT o.storage_key,o.byte_count,o.state FROM cahier_corpus_objects o
      WHERE o.state='ready' AND ${notPinned} AND ${unprotected}
      ORDER BY o.created_at,o.storage_key LIMIT ?`,
      [
        at,
        active,
        await setting(tx, "head"),
        await setting(tx, "published"),
        active,
        limit,
      ],
    );
  }

  async function cleanup(now = clock(), requested = 0) {
    const plan = await db.transaction(async (tx) => {
      await lock(tx);
      const at = now.toISOString();
      const failed = await failedRun(tx);
      if (failed && failed.until <= at) await releaseFailed(tx);
      const dirty = Boolean(await setting(tx, "storageDirty"));
      const expired = await tx.query<{ id: string }>(
        "SELECT id FROM cahier_corpus_pins WHERE expires_at<=? ORDER BY expires_at LIMIT ?",
        [at, batchSize + 1],
      );
      for (const { id } of expired.slice(0, batchSize))
        await tx.execute(
          "DELETE FROM cahier_corpus_pins WHERE id=? AND expires_at<=?",
          [id, at],
        );
      const due = await tx.query(
        "SELECT storage_key FROM cahier_corpus_objects WHERE state IN ('reserved','deleting') AND until_at<=? LIMIT 1",
        [at],
      );
      if (!requested && !dirty && !due.length)
        return { deleting: [], lease: "", more: expired.length > batchSize };
      const { stored, reserved } = await usage(tx);
      const candidates = await destructiveCandidates(
        tx,
        now,
        requested,
        stored + reserved,
        batchSize + 1,
      );
      const deleting: Stored[] = [];
      let bytes = 0;
      const lease = after(now, deletionLeaseMs);
      for (const candidate of candidates) {
        if (
          deleting.length === batchSize ||
          (deleting.length && bytes + Number(candidate.byte_count) > batchBytes)
        )
          break;
        await tx.execute(
          "UPDATE cahier_corpus_objects SET state='deleting',until_at=? WHERE storage_key=?",
          [lease, candidate.storage_key],
        );
        deleting.push(candidate);
        bytes += Number(candidate.byte_count);
        // Stop once the budget can accommodate the pending write. Remaining
        // unused objects are handled by the next pass.
        if (
          stored + reserved + requested > fileLimit &&
          stored + reserved + requested - bytes <= fileLimit
        )
          break;
      }
      if (dirty && deleting.length === candidates.length)
        await setSetting(tx, "storageDirty", "");
      const releasing = deleting.reduce(
        (total, { state, byte_count }) =>
          total + (state === "reserved" ? Number(byte_count) : 0),
        0,
      );
      if (releasing) await account(tx, releasing, -releasing);
      return {
        deleting,
        lease,
        more: candidates.length > deleting.length || expired.length > batchSize,
      };
    });

    for (const candidate of plan.deleting) {
      try {
        await blobs.remove(candidate.storage_key);
      } catch {
        // The deleting row is a durable retry and remains charged until the
        // backing store acknowledges the deletion.
        continue;
      }
      await db.transaction(async (tx) => {
        await lock(tx);
        const deleted = await tx.execute(
          "DELETE FROM cahier_corpus_objects WHERE storage_key=? AND state='deleting' AND until_at=?",
          [candidate.storage_key, plan.lease],
        );
        if (!deleted.changes) return;
        await account(tx, -Number(candidate.byte_count), 0);
        await tx.execute("DELETE FROM cahier_parts WHERE storage_key=?", [
          candidate.storage_key,
        ]);
        const records = JSON.parse(
          (await setting(tx, "storagePruned")) || "null",
        ) as {
          last: Pruned;
          total: { bytes: number; contents: number };
        } | null;
        const bytes = Number(candidate.byte_count);
        await setSetting(
          tx,
          "storagePruned",
          JSON.stringify({
            last: {
              at: now.toISOString(),
              contents:
                (records?.last.at === now.toISOString()
                  ? records.last.contents
                  : 0) + 1,
              bytes:
                (records?.last.at === now.toISOString()
                  ? records.last.bytes
                  : 0) + bytes,
            },
            total: {
              bytes: (records?.total.bytes || 0) + bytes,
              contents: (records?.total.contents || 0) + 1,
            },
          }),
        );
      });
    }
    return plan.more || plan.deleting.length > 0;
  }

  async function allocate(
    key: string,
    wanted: number,
    now: Date,
    mode: "exact" | "partial" | "extend",
  ) {
    const exact = mode !== "partial";
    const extending = mode === "extend";
    requireCorpus(
      wanted <= fileLimit || !exact,
      "CORPUS_STORAGE_BUDGET_REACHED",
    );
    const requested = Math.min(fileLimit, wanted);
    const attempt = () =>
      db.transaction(async (tx) => {
        await lock(tx);
        const [allocation] = extending
          ? await tx.query<{ byte_count: number }>(
              "SELECT byte_count FROM cahier_corpus_objects WHERE storage_key=? AND state='reserved' AND until_at>?",
              [key, now.toISOString()],
            )
          : [];
        requireCorpus(!extending || allocation, "CORPUS_TRANSFER_REPLACED");
        const previous = allocation ? Number(allocation.byte_count) : 0;
        const needed = Math.max(0, requested - previous);
        const { stored, reserved } = await usage(tx);
        const free = Math.max(0, fileLimit - stored - reserved);
        if (exact && free < needed) return { needed, bytes: null };
        const added = Math.min(free, needed);
        const bytes = previous + added;
        if (extending)
          await tx.execute(
            "UPDATE cahier_corpus_objects SET byte_count=?,until_at=? WHERE storage_key=?",
            [bytes, after(now, writeLeaseMs), key],
          );
        else
          await tx.execute(
            "INSERT INTO cahier_corpus_objects(storage_key,byte_count,state,until_at,created_at) VALUES (?,?,'reserved',?,?)",
            [key, bytes, after(now, writeLeaseMs), now.toISOString()],
          );
        if (added) await account(tx, 0, added);
        const current = exact ? await demand(tx, now) : null;
        if (current && added >= current.bytes)
          await setSetting(tx, "storageDemand", "");
        return { needed, bytes };
      });
    const first = await attempt();
    if (first.bytes !== null) return first.bytes;
    const extendingKey = extending ? key : "";
    if (await pressureAt(now, first.needed, extendingKey)) {
      await cleanup(now, first.needed);
      const retried = await attempt();
      if (retried.bytes !== null) return retried.bytes;
    }
    // Keep diagnostics for the blocked write. Only a live allocation attempt
    // supplies the demand for pruning published originals.
    await db.transaction(async (tx) => {
      await lock(tx);
      await setSetting(
        tx,
        "storageDemand",
        JSON.stringify({ bytes: first.needed, until: after(now, demandMs) }),
      );
    });
    const retryAt = await pressureAt(now, first.needed, extendingKey);
    if (retryAt) throw new CorpusStorageRetry(wanted, retryAt);
    throw new CorpusError("CORPUS_STORAGE_BUDGET_REACHED");
  }

  async function complete(tx: SqlExecutor, key: string, bytes: number) {
    await lock(tx);
    const [allocation] = await tx.query<{ byte_count: number }>(
      "SELECT byte_count FROM cahier_corpus_objects WHERE storage_key=? AND state='reserved' AND byte_count>=?",
      [key, bytes],
    );
    requireCorpus(allocation, "CORPUS_TRANSFER_REPLACED");
    await tx.execute(
      "UPDATE cahier_corpus_objects SET byte_count=?,state='ready',until_at=NULL WHERE storage_key=?",
      [bytes, key],
    );
    await account(tx, bytes, -Number(allocation.byte_count));
  }

  async function discard(key: string, now: Date) {
    await db.transaction(async (tx) => {
      await lock(tx);
      await tx.execute(
        "UPDATE cahier_corpus_objects SET until_at=? WHERE storage_key=? AND state='reserved'",
        [now.toISOString(), key],
      );
    });
  }

  async function pin(key: string) {
    const id = randomUUID();
    const now = clock();
    const pinned = await db.transaction(async (tx) => {
      await lock(tx);
      const [row] = await tx.query(
        "SELECT storage_key FROM cahier_corpus_objects WHERE storage_key=? AND state='ready'",
        [key],
      );
      if (!row) return false;
      await tx.execute(
        "INSERT INTO cahier_corpus_pins(id,storage_key,expires_at) VALUES (?,?,?)",
        [id, key, after(now, readLeaseMs)],
      );
      return true;
    });
    if (!pinned) return null;
    return async () => {
      await db
        .execute("DELETE FROM cahier_corpus_pins WHERE id=?", [id])
        .catch(() => undefined);
    };
  }

  async function open(key: string, range?: { offset: number; length: number }) {
    let active = await pin(key);
    if (!active) return null;
    const release = async () => {
      await active?.();
      active = null;
    };
    let response: ReadableStream<Uint8Array> | null;
    try {
      response = await blobs.open(key, range);
    } catch (error) {
      await release();
      throw error;
    }
    if (!response) {
      await release();
      return null;
    }
    const reader = response.getReader();
    let renewedAt = clock().getTime();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const current = clock();
          if (current.getTime() - renewedAt > readLeaseMs / 2) {
            // Hold the earlier pin until the replacement exists so a cleanup
            // cannot interleave between the two leases.
            const replacement = await pin(key);
            requireCorpus(replacement, "CORPUS_FILE_NOT_FOUND");
            await release();
            active = replacement;
            renewedAt = current.getTime();
          }
          const result = await reader.read();
          if (!result.done) return controller.enqueue(result.value);
          await release();
          controller.close();
        } catch (error) {
          await reader.cancel().catch(() => undefined);
          await release();
          throw error;
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          await release();
        }
      },
    });
  }

  async function pendingAt(now = clock(), tx: SqlExecutor = db) {
    const [row] = await tx.query<{ due: string | null }>(
      "SELECT MIN(until_at) due FROM cahier_corpus_objects WHERE state IN ('reserved','deleting')",
    );
    const active = await setting(tx, "active");
    const stages = JSON.parse(
      (await setting(tx, "collectorActivity")) || "null",
    ) as { id: string; until: string } | null;
    const collector = stages?.id === active ? stages.until : null;
    const [pin] = await tx.query<{ due: string | null }>(
      "SELECT MIN(expires_at) due FROM cahier_corpus_pins",
    );
    const maintenance = (await setting(tx, "storageDirty"))
      ? now.toISOString()
      : null;
    const failed = await failedRun(tx);
    const due = [
      row.due,
      collector,
      pin?.due || null,
      maintenance,
      failed?.until || null,
    ]
      .filter((value) => value !== null)
      .sort();
    return due[0] || null;
  }

  async function status(now = clock()): Promise<CorpusStorageStatus> {
    const { stored, reserved } = await usage(db);
    const active = await setting(db, "active");
    const [reclaimable] = await db.query<{ bytes: number }>(
      `SELECT COALESCE(SUM(o.byte_count),0) bytes FROM cahier_corpus_objects o WHERE o.state='ready' AND ${notPinned} AND ${unprotected}`,
      [
        now.toISOString(),
        active,
        await setting(db, "head"),
        await setting(db, "published"),
        active,
      ],
    );
    const recoverable = Number(reclaimable.bytes);
    const current = await demand(db, now);
    const deficitBytes = Math.max(
      0,
      stored + reserved + (current?.bytes || 0) - fileLimit,
    );
    const scheduled =
      deficitBytes > 0
        ? await pressureAt(now, current?.bytes || 0)
        : await pendingAt(now);
    const retryAt =
      scheduled && (deficitBytes > 0 || scheduled <= now.toISOString())
        ? scheduled
        : null;
    const records = JSON.parse(
      (await setting(db, "storagePruned")) || "null",
    ) as { last: Pruned; total: { bytes: number; contents: number } } | null;
    return {
      fileLimit,
      fileBytes: stored + reserved,
      storedBytes: stored,
      reservedBytes: reserved,
      freeBytes: Math.max(0, fileLimit - stored - reserved),
      recoverableBytes: recoverable,
      protectedBytes: Math.max(0, stored - recoverable),
      lastPrune: records?.last || null,
      totalPruned: records?.total || { bytes: 0, contents: 0 },
      cleanup: {
        state: retryAt ? "running" : deficitBytes ? "capacity" : "idle",
        deficitBytes,
        targetDeficitBytes: deficitBytes,
        retryAt,
        quotaCode: null,
      },
    };
  }
  return {
    initialize,
    markDirty,
    keepFailed,
    failedRun,
    releaseFailed,
    pin,
    fits,
    reserve: (key: string, wanted: number, now: Date, exact = true) =>
      allocate(key, wanted, now, exact ? "exact" : "partial"),
    extend: (key: string, wanted: number, now: Date) =>
      allocate(key, wanted, now, "extend"),
    complete,
    discard,
    open,
    cleanup,
    status,
    pendingAt,
  };
}
