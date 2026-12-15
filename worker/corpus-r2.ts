import { createHash, randomUUID } from "node:crypto";
import {
  CORPUS_FILE_LIMIT,
  CorpusError,
  requireCorpus,
} from "../server/corpus.ts";
import type { Database } from "../server/database.ts";
import type { CorpusR2Budget } from "../server/corpus-r2-budget.ts";
import type { WritableCorpusBlobs } from "../server/corpus-storage.ts";

const RETRY_DELAY = 60_000;
const UNCERTAIN_UPLOAD_DELAY = 15 * 60_000;
const CLEANUP_LIMIT = 16;
const prefix = "cahier-de-corpus/";

type Location = { key: string; object_key: string; bytes: number };
type Options = { clock?: () => number; onCleanup?: () => void };

function assertBlob(key: string, bytes: number) {
  requireCorpus(/^sha256\/[a-f0-9]{64}$/.test(key), "INVALID_SHA256");
  requireCorpus(
    Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= CORPUS_FILE_LIMIT,
    "FILE_SIZE_MISMATCH",
  );
}

async function checkOriginal(
  body: ReadableStream<Uint8Array>,
  key: string,
  bytes: number,
  writable?: WritableStream<Uint8Array>,
) {
  const reader = body.getReader();
  const writer = writable?.getWriter();
  const digest = createHash("sha256");
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      requireCorpus(length <= bytes, "FILE_INTEGRITY_CHECK_FAILED");
      digest.update(value);
      if (writer) await writer.write(value);
    }
    requireCorpus(
      length === bytes && digest.digest("hex") === key.slice(7),
      "FILE_INTEGRITY_CHECK_FAILED",
    );
    if (writer) await writer.close();
  } catch (error) {
    await writer?.abort(error).catch(() => {});
    throw error;
  } finally {
    writer?.releaseLock();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createCorpusR2Blobs(
  db: Database,
  bucket: Pick<R2Bucket, "get" | "put" | "delete">,
  budget: CorpusR2Budget,
  { clock = Date.now, onCleanup }: Options = {},
) {
  db.exec(`CREATE TABLE IF NOT EXISTS corpus_r2_objects (
    key TEXT PRIMARY KEY, object_key TEXT UNIQUE NOT NULL, bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS corpus_r2_pending (
      key TEXT PRIMARY KEY, object_key TEXT UNIQUE NOT NULL,
      bytes INTEGER NOT NULL, cleanup_after INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS corpus_r2_cleanup ON corpus_r2_pending(cleanup_after);`);
  const active = new Set<string>();
  const unclaimed = () => JSON.stringify([...active]);
  const object = (key: string) =>
    db
      .prepare<Location>("SELECT * FROM corpus_r2_objects WHERE key=?")
      .get(key);
  const pending = (key: string) =>
    db
      .prepare<Location>("SELECT * FROM corpus_r2_pending WHERE key=?")
      .get(key);

  const nextCleanup = () =>
    db
      .prepare<{ at: number | null }>(
        `SELECT min(cleanup_after) at FROM corpus_r2_pending
       WHERE key NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(unclaimed())!.at;

  function deferCleanup(key: string, delay: number) {
    db.prepare("UPDATE corpus_r2_pending SET cleanup_after=? WHERE key=?").run(
      clock() + delay,
      key,
    );
  }

  async function cleanup() {
    const candidates = db
      .prepare<Location>(
        `SELECT key,object_key,bytes FROM corpus_r2_pending
       WHERE cleanup_after<=? AND key NOT IN (SELECT value FROM json_each(?))
       ORDER BY cleanup_after,key LIMIT ?`,
      )
      .all(clock(), unclaimed(), CLEANUP_LIMIT);
    let cleaned = 0;
    for (const candidate of candidates) {
      if (
        active.has(candidate.key) ||
        pending(candidate.key)?.object_key !== candidate.object_key
      )
        continue;
      active.add(candidate.key);
      try {
        await bucket.delete(candidate.object_key);
        db.transaction(() => {
          db.prepare("DELETE FROM corpus_r2_pending WHERE object_key=?").run(
            candidate.object_key,
          );
          budget.release(candidate.object_key);
        });
        cleaned++;
      } catch {
        deferCleanup(candidate.key, RETRY_DELAY);
      } finally {
        active.delete(candidate.key);
      }
    }
    return cleaned;
  }

  async function read(
    location: Location,
    range?: { offset: number; length: number },
  ) {
    const { offset, length } = range ?? { offset: 0, length: location.bytes };
    requireCorpus(
      Number.isSafeInteger(offset) &&
        Number.isSafeInteger(length) &&
        offset >= 0 &&
        length >= 0 &&
        offset + length <= location.bytes,
      "INVALID_BLOB_RANGE",
    );
    budget.charge("B");
    // R2 rejects zero-length ranges. Check that the underlying object exists
    // even if the caller needs no bytes, then close its body.
    const remote = await bucket
      .get(location.object_key, range && length ? { range } : undefined)
      .catch(() => {
        throw new CorpusError("CORPUS_R2_READ_FAILED");
      });
    if (!remote || remote.size !== location.bytes) {
      await remote?.body.cancel().catch(() => {});
      throw new CorpusError("CORPUS_R2_READ_FAILED");
    }
    if (range && !length) {
      await remote.body.cancel();
      return { size: 0, body: new Response("").body! };
    }
    return { size: length, body: remote.body as ReadableStream<Uint8Array> };
  }

  async function verifyLocation(location: Location) {
    const { body } = await read(location);
    await checkOriginal(body, location.key, location.bytes);
  }

  async function upload(location: Location, body: ReadableStream<Uint8Array>) {
    const stream = new FixedLengthStream(location.bytes);
    const copied = checkOriginal(
      body,
      location.key,
      location.bytes,
      stream.writable,
    );
    const uploaded = bucket
      .put(location.object_key, stream.readable, {
        sha256: location.key.slice(7),
        storageClass: "Standard",
      })
      .catch(async (error: unknown) => {
        await stream.readable.cancel().catch(() => {});
        throw error;
      });
    const [copy, remote] = await Promise.allSettled([copied, uploaded]);
    if (copy.status === "rejected" && copy.reason instanceof CorpusError)
      throw copy.reason;
    requireCorpus(
      copy.status === "fulfilled" &&
        remote.status === "fulfilled" &&
        remote.value.size === location.bytes,
      "CORPUS_R2_WRITE_FAILED",
    );
  }

  const blobs: WritableCorpusBlobs & {
    has(key: string, bytes?: number): boolean;
    verify(key: string): Promise<boolean>;
    cleanup(): Promise<number>;
    nextCleanup(): number | null;
  } = {
    // Only uncommitted objects are ever deleted by this adapter. Published
    // originals need no deletion pin in R2; the SQLite adapter retains its own.
    pinned: () => new Set(),
    hold: () => () => {},
    databaseReserved: () => 0,
    async get(key, range) {
      const location = object(key);
      return location ? read(location, range) : null;
    },
    has(key, bytes) {
      const location = object(key);
      return !!location && (bytes === undefined || bytes === location.bytes);
    },
    async verify(key) {
      const location = object(key);
      if (!location) return false;
      await verifyLocation(location);
      return true;
    },
    cleanup,
    nextCleanup,
    prepare(files) {
      let total = 0;
      for (const [key, bytes] of new Map(
        files.map((file) => [file.key, file.bytes]),
      )) {
        assertBlob(key, bytes);
        const existing = object(key);
        if (existing)
          requireCorpus(existing.bytes === bytes, "FILE_SIZE_MISMATCH");
        else {
          requireCorpus(!pending(key), "CORPUS_R2_TRANSFER_PENDING");
          total += bytes;
        }
      }
      budget.prepare(total);
    },
    async put(key, body, bytes, attach) {
      const staged = await blobs.stage(key, body, bytes);
      try {
        db.transaction(() => {
          staged.commit();
          attach?.();
        });
      } finally {
        staged.dispose();
      }
    },
    async stage(key, body, bytes) {
      assertBlob(key, bytes);
      const existing = object(key);
      if (existing) {
        requireCorpus(existing.bytes === bytes, "FILE_SIZE_MISMATCH");
        await checkOriginal(body, key, bytes);
        return { commit() {}, dispose() {} };
      }
      requireCorpus(!pending(key), "CORPUS_R2_TRANSFER_PENDING");
      const location = {
        key,
        object_key: prefix + key + "/" + randomUUID(),
        bytes,
      };
      db.transaction(() => {
        budget.reserve(location.object_key, bytes);
        budget.charge("A");
        db.prepare("INSERT INTO corpus_r2_pending VALUES (?,?,?,?)").run(
          key,
          location.object_key,
          bytes,
          clock() + UNCERTAIN_UPLOAD_DELAY,
        );
      });
      active.add(key);
      let uploaded = false;
      try {
        await upload(location, body);
        uploaded = true;
        await verifyLocation(location);
      } catch (error) {
        // A failed PUT can have an ambiguous outcome. Keep the reservation
        // while it settles, and only release it after R2 confirms deletion.
        if (uploaded) deferCleanup(key, 0);
        active.delete(key);
        onCleanup?.();
        throw error;
      }
      let disposed = false;
      return {
        commit() {
          requireCorpus(!disposed, "CORPUS_UPLOAD_CLOSED");
          db.prepare("INSERT INTO corpus_r2_objects VALUES (?,?,?)").run(
            key,
            location.object_key,
            bytes,
          );
          db.prepare("DELETE FROM corpus_r2_pending WHERE key=?").run(key);
          db.prepare("DELETE FROM corpus_pruned_content WHERE sha256=?").run(
            key.slice(7),
          );
          budget.commit(location.object_key);
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          active.delete(key);
          // A transaction that failed to attach corpus metadata rolled back
          // the location and kept its pending row and reservation.
          if (pending(key)) {
            deferCleanup(key, 0);
            onCleanup?.();
          }
        },
      };
    },
  };
  return blobs;
}
