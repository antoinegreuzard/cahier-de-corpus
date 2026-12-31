import { createHash, randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { requireCorpus } from "./corpus.ts";
import type { CorpusBlobs } from "./corpus-blobs.ts";
import {
  initializeStorageCounters,
  corpusStorageBytes,
} from "./corpus-counters.ts";
import {
  CORPUS_STORAGE_BUDGET,
  CORPUS_DATABASE_BUDGET,
} from "./corpus-retention.ts";
import { isDailyCorpusQuota, transferFailure } from "./transfer-failure.ts";
export {
  CORPUS_STORAGE_BUDGET,
  CORPUS_DATABASE_BUDGET,
} from "./corpus-retention.ts";

export const CORPUS_CHUNK = 256 * 1024;
export type StagedCorpusBlob = { commit(): void; dispose(): void };
export type WritableCorpusBlobs = CorpusBlobs & {
  stage(
    key: string,
    body: ReadableStream<Uint8Array>,
    bytes: number,
  ): Promise<StagedCorpusBlob>;
  prepare(files: { key: string; bytes: number }[]): void;
  databaseReserved(): number;
  pinned(): ReadonlySet<string>;
  hold(keys: string[]): () => void;
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    bytes: number,
    attach?: () => void,
  ): Promise<void>;
};

// Uses the existing SQLite Durable Object, without another storage product.
// Blobs become readable only after the complete byte count and hash are checked.
export function createCorpusBlobs(
  db: Database,
  budget = CORPUS_STORAGE_BUDGET,
  databaseBytes: () => number = () => 0,
  makeRoom?: (
    bytes: number,
    databaseReserve: number,
    pinned: ReadonlySet<string>,
  ) => void,
  onRelease?: () => void,
  databaseLimit = CORPUS_DATABASE_BUDGET,
): WritableCorpusBlobs {
  const active = new Map<string, number>();
  const pendingWrites = new Map<string, number>();
  const pin = (key: string) => active.set(key, (active.get(key) || 0) + 1);
  const unpin = (key: string) => {
    const count = active.get(key)! - 1;
    if (count) active.set(key, count);
    else {
      active.delete(key);
      onRelease?.();
    }
  };
  db.exec(`CREATE TABLE IF NOT EXISTS corpus_blobs (
    key TEXT PRIMARY KEY, upload_id TEXT NOT NULL, bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS corpus_blob_uploads (
    id TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS corpus_blob_chunks (
    upload_id TEXT NOT NULL, position INTEGER NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY(upload_id, position));
    CREATE TABLE IF NOT EXISTS corpus_pruned_content (
      sha256 TEXT PRIMARY KEY, pruned_at TEXT NOT NULL, bytes INTEGER NOT NULL);`);
  initializeStorageCounters(db);
  const discard = (id: string) => {
    db.prepare("DELETE FROM corpus_blob_chunks WHERE upload_id=?").run(id);
    db.prepare("DELETE FROM corpus_blob_uploads WHERE id=?").run(id);
  };
  // Constructor runs once behind the DO concurrency barrier. Interrupted
  // uploads have no verified blob record and can safely be retried.
  try {
    for (const row of db
      .prepare<{ id: string }>("SELECT id FROM corpus_blob_uploads")
      .all())
      db.transaction(() => discard(row.id));
  } catch (error) {
    // Reading does not need this cleanup: leave it to the next start.
    if (!isDailyCorpusQuota(transferFailure(error))) throw error;
  }
  const object = (key: string) =>
    db
      .prepare<{ upload_id: string; bytes: number }>(
        "SELECT upload_id,bytes FROM corpus_blobs WHERE key=?",
      )
      .get(key);
  const databaseReserved = () =>
    [...pendingWrites.values()].reduce((sum, bytes) => sum + bytes, 0);
  return {
    pinned: () => new Set(active.keys()),
    databaseReserved,
    prepare(files) {
      const unique = new Map(files.map(({ key, bytes }) => [key, bytes]));
      let bytes = 0;
      for (const [key, size] of unique) {
        const stored = object(key);
        if (stored) requireCorpus(stored.bytes === size, "FILE_SIZE_MISMATCH");
        else bytes += size;
      }
      if (bytes) makeRoom?.(bytes, bytes, new Set(active.keys()));
    },
    hold(keys) {
      for (const key of keys) pin(key);
      let released = false;
      return () => {
        if (!released) for (const key of keys) unpin(key);
        released = true;
      };
    },
    async put(key, body, bytes, attach) {
      const staged = await this.stage(key, body, bytes);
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
      requireCorpus(/^sha256\/[a-f0-9]{64}$/.test(key), "INVALID_SHA256");
      requireCorpus(
        Number.isSafeInteger(bytes) && bytes >= 0,
        "FILE_SIZE_MISMATCH",
      );
      const known = object(key);
      if (known) requireCorpus(known.bytes === bytes, "FILE_SIZE_MISMATCH");
      const id = randomUUID();
      if (!known) makeRoom?.(bytes, bytes, new Set(active.keys()));
      if (!known)
        db.transaction(() => {
          const used = corpusStorageBytes(db);
          requireCorpus(
            used + bytes <= budget &&
              databaseBytes() + databaseReserved() + bytes < databaseLimit,
            "CORPUS_STORAGE_BUDGET_REACHED",
          );
          db.prepare("INSERT INTO corpus_blob_uploads VALUES (?,?)").run(
            id,
            bytes,
          );
        });
      if (!known) pendingWrites.set(id, bytes);
      const reader = body.getReader(),
        digest = createHash("sha256");
      let count = 0,
        position = 0,
        buffered = 0;
      let chunks: Uint8Array[] = [];
      pin(key);
      const flush = () => {
        if (buffered && !known) {
          db.prepare("INSERT INTO corpus_blob_chunks VALUES (?,?,?)").run(
            id,
            position++,
            Buffer.concat(chunks),
          );
          pendingWrites.set(id, pendingWrites.get(id)! - buffered);
        }
        chunks = [];
        buffered = 0;
      };
      let returned = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          count += value.length;
          requireCorpus(count <= bytes, "FILE_INTEGRITY_CHECK_FAILED");
          digest.update(value);
          if (!known)
            for (let offset = 0; offset < value.length;) {
              const end = Math.min(
                value.length,
                offset + CORPUS_CHUNK - buffered,
              );
              chunks.push(value.subarray(offset, end));
              buffered += end - offset;
              offset = end;
              if (buffered === CORPUS_CHUNK) flush();
            }
        }
        requireCorpus(
          count === bytes && digest.digest("hex") === key.slice(7),
          "FILE_INTEGRITY_CHECK_FAILED",
        );
        flush();
        let disposed = false;
        returned = true;
        return {
          // The caller commits bytes and corpus references in one synchronous
          // transaction. A failed attachment leaves only a disposable upload.
          commit() {
            requireCorpus(!disposed, "CORPUS_UPLOAD_CLOSED");
            if (!known) {
              const current = object(key);
              if (current && current.upload_id !== id) discard(id);
              else if (!current) {
                db.prepare("INSERT INTO corpus_blobs VALUES (?,?,?)").run(
                  key,
                  id,
                  bytes,
                );
                db.prepare("DELETE FROM corpus_blob_uploads WHERE id=?").run(
                  id,
                );
              }
              db.prepare(
                "DELETE FROM corpus_pruned_content WHERE sha256=?",
              ).run(key.slice(7));
            }
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            try {
              if (!known && object(key)?.upload_id !== id)
                db.transaction(() => discard(id));
            } finally {
              unpin(key);
            }
          },
        };
      } catch (error) {
        if (!known) db.transaction(() => discard(id));
        throw error;
      } finally {
        pendingWrites.delete(id);
        if (!returned) unpin(key);
        await reader.cancel().catch(() => {});
      }
    },
    async get(key, range) {
      const found = object(key);
      if (!found) return null;
      let offset = range?.offset ?? 0;
      const length = range?.length ?? found.bytes;
      requireCorpus(
        Number.isSafeInteger(offset) &&
          Number.isSafeInteger(length) &&
          offset >= 0 &&
          length >= 0 &&
          offset + length <= found.bytes,
        "INVALID_BLOB_RANGE",
      );
      const end = offset + length;
      pin(key);
      let released = false;
      const release = () => {
        if (!released) unpin(key);
        released = true;
      };
      return {
        size: length,
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            try {
              if (offset >= end) {
                release();
                controller.close();
                return;
              }
              const position = Math.floor(offset / CORPUS_CHUNK);
              const row = db
                .prepare<{ data: Uint8Array | ArrayBuffer }>(
                  "SELECT data FROM corpus_blob_chunks WHERE upload_id=? AND position=?",
                )
                .get(found.upload_id, position);
              if (!row?.data.byteLength) release();
              requireCorpus(row?.data.byteLength, "ORIGINAL_CHUNK_UNAVAILABLE");
              const data =
                row.data instanceof ArrayBuffer
                  ? new Uint8Array(row.data)
                  : row.data;
              const start = offset % CORPUS_CHUNK;
              const part = data.subarray(
                start,
                Math.min(data.length, start + end - offset),
              );
              if (!part.length) release();
              requireCorpus(part.length, "ORIGINAL_CHUNK_UNAVAILABLE");
              offset += part.length;
              controller.enqueue(part);
            } catch (error) {
              release();
              throw error;
            }
          },
          cancel: release,
        }),
      };
    },
  };
}
