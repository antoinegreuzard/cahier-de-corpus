import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { CorpusFile, CorpusStorageStatus } from "../shared/corpus.ts";
import type { Store } from "./archive.ts";
import {
  CORPUS_FILE_LIMIT,
  CORPUS_MANIFEST_LIMIT,
  CorpusError,
  requireCorpus,
  sha,
  type Corpus,
} from "./corpus.ts";
import { blobKey } from "./corpus-blobs.ts";
import { CORPUS_STORAGE_BUDGET } from "./corpus-limits.ts";
import {
  checkedInventory,
  CorpusSourceError,
  type CorpusSource,
  type CorpusSourceEntry,
} from "./corpus-sources/source.ts";
import type { WritableCorpusBlobs } from "./corpus-storage.ts";
import { localDate, localParts } from "./schedule.ts";
import { transferFailure } from "./transfer-failure.ts";

const SOURCE_SETTING = "corpusSourceIdentity";
const JOB_SETTING = "corpusSourceJob";
const CLEANUP_RETRY_MS = 60_000;
const SCHEDULE_SETTING = "corpusSourceDailyDate";
type Job = {
  state: "queued" | "running" | "complete" | "failed";
  at: string;
  error?: string;
  attempts?: number;
  retryAt?: string;
};

export function sourceIdentity(source: CorpusSource) {
  return sha(JSON.stringify([source.kind, source.identity]));
}

export function bindCorpusSource(store: Store, identity: string) {
  const saved = store.getSetting(SOURCE_SETTING);
  if (saved === identity) return;
  requireCorpus(!hasCorpusRuns(store), "CORPUS_SOURCE_MISMATCH");
  store.db.transaction(() => {
    store.setSetting(SOURCE_SETTING, identity);
    if (saved) {
      store.setSetting(JOB_SETTING, "");
      store.setSetting(SCHEDULE_SETTING, "");
    }
  });
}

export function hasConfiguredCorpus(store: Store) {
  return Boolean(store.getSetting(SOURCE_SETTING)) && hasCorpusRuns(store);
}

function hasCorpusRuns(store: Store) {
  const { db } = store;
  return Boolean(
    store.getSetting("corpusHead") ||
    (db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name='corpus_runs' AND type='table'",
      )
      .get() &&
      db.prepare("SELECT 1 FROM corpus_runs LIMIT 1").get()),
  );
}

type Original = { location: string; hash: string; bytes: number };

async function stageOriginal(
  source: CorpusSource,
  entry: CorpusSourceEntry,
  location: string,
  signal: AbortSignal,
): Promise<Original> {
  let bytes = 0;
  const hash = createHash("sha256");
  const sourceBody = await source.open(entry);
  await pipeline(
    Readable.fromWeb(sourceBody as unknown as NodeReadableStream<Uint8Array>),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > CORPUS_FILE_LIMIT || bytes > (entry.bytes ?? Infinity)) {
          callback(new CorpusError("FILE_SIZE_MISMATCH"));
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    }),
    createWriteStream(location, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  requireCorpus(
    entry.bytes === null || entry.bytes === bytes,
    "FILE_SIZE_MISMATCH",
  );
  return { location, hash: hash.digest("hex"), bytes };
}

function normalizedInventory(entries: CorpusSourceEntry[]) {
  requireCorpus(entries.length > 0, "INVALID_CORPUS_MANIFEST");
  const records = checkedInventory(
    entries.map(({ id, path, revision, modifiedAt, mime, bytes }) => ({
      id,
      path: path.normalize("NFC"),
      revision,
      modifiedAt,
      mime,
      bytes,
    })),
  );
  const serialized = JSON.stringify(records);
  requireCorpus(
    Buffer.byteLength(serialized) <= CORPUS_MANIFEST_LIMIT,
    "CORPUS_MANIFEST_TOO_LARGE",
  );
  return { records, hash: sha(serialized) };
}

export async function syncCorpusSource({
  source,
  corpus,
  blobs,
  staging,
  stagingLimit = CORPUS_STORAGE_BUDGET,
  signal,
  exportBytes,
  anticipate,
  received = () => {},
}: {
  source: CorpusSource;
  corpus: Corpus;
  blobs: WritableCorpusBlobs;
  staging: string;
  stagingLimit?: number;
  signal: AbortSignal;
  exportBytes: (id: string, transportId: string) => number | undefined;
  anticipate: (runId: string) => void;
  received?: () => void;
}) {
  const sourceId = sourceIdentity(source);
  const originals = await source.inventory();
  const inventory = normalizedInventory(originals);
  const entries = new Map(originals.map((entry) => [entry.id, entry]));
  const directory = await mkdtemp(join(staging, "run-"));
  try {
    const files: CorpusFile[] = [];
    const inputs = new Map<string, CorpusSourceEntry>();
    const exports = new Map<string, Original>();
    let stagedBytes = 0;
    for (const entry of inventory.records) {
      signal.throwIfAborted();
      const libraryId = `libfile_${sha(JSON.stringify([sourceId, entry.id]))}`;
      const transportId = sha(
        JSON.stringify([
          entry.revision,
          entry.modifiedAt,
          entry.bytes,
          entry.mime,
        ]),
      );
      let bytes = entry.bytes;
      const original = entries.get(entry.id)!;
      if (bytes === null) {
        bytes = exportBytes(libraryId, transportId) ?? null;
        if (bytes === null) {
          const item = await stageOriginal(
            source,
            original,
            join(directory, libraryId),
            signal,
          );
          stagedBytes += item.bytes;
          requireCorpus(
            stagedBytes <= stagingLimit,
            "CORPUS_STORAGE_BUDGET_REACHED",
          );
          exports.set(libraryId, item);
          bytes = item.bytes;
        }
      }
      inputs.set(libraryId, original);
      files.push({
        libraryId,
        path: entry.path,
        transportId,
        revision: entry.revision,
        bytes,
        modifiedAt: entry.modifiedAt,
        mime: entry.mime,
      });
    }
    const manifest = { schema_version: 4, sourceId, complete: true, files };
    requireCorpus(
      Buffer.byteLength(JSON.stringify(manifest)) <= CORPUS_MANIFEST_LIMIT,
      "CORPUS_MANIFEST_TOO_LARGE",
    );
    const started = corpus.begin(manifest);
    const runId = started.run!.id;
    if (started.run?.state === "staging") anticipate(runId);
    for (
      let missing = started.missing;
      missing.length;
      missing = corpus.status(runId).missing
    ) {
      for (const file of missing) {
        signal.throwIfAborted();
        const item =
          exports.get(file.libraryId) ??
          (await stageOriginal(
            source,
            inputs.get(file.libraryId)!,
            join(directory, file.libraryId),
            signal,
          ));
        const key = blobKey(item.hash);
        blobs.prepare([{ key, bytes: file.bytes }]);
        await blobs.put(
          key,
          Readable.toWeb(
            createReadStream(item.location, { signal }),
          ) as unknown as ReadableStream<Uint8Array>,
          file.bytes,
          () => corpus.received(runId, file.libraryId, file, item.hash),
        );
        received();
        await rm(item.location);
      }
    }
    signal.throwIfAborted();
    requireCorpus(
      normalizedInventory(await source.inventory()).hash === inventory.hash,
      "SOURCE_CHANGED_REINVENTORY_REQUIRED",
    );
    signal.throwIfAborted();
    return corpus.commit(runId, manifest);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

export async function createCorpusSync(options: {
  source: CorpusSource;
  store: Store;
  corpus: Corpus;
  blobs: WritableCorpusBlobs;
  staging: string;
  stagingLimit?: number;
  anticipate: (runId: string) => void;
  cleanup: () => CorpusStorageStatus["cleanup"];
}) {
  const { source, store, staging } = options;
  await mkdir(staging, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(staging)) {
    if (/^run-[a-zA-Z0-9]+$/.test(entry))
      await rm(join(staging, entry), { force: true, recursive: true });
  }
  const exported = store.db.prepare<{ bytes: number }>(`
    SELECT json_extract(e.metadata,'$.bytes') bytes FROM corpus_entries e
    WHERE e.library_id=? AND json_extract(e.metadata,'$.transportId')=? AND e.sha256 IS NOT NULL
    ORDER BY rowid DESC LIMIT 1
  `);
  const abort = new AbortController();
  let running: Promise<void> | null = null;
  let job = JSON.parse(store.getSetting(JOB_SETTING) || "null") as Job | null;
  const save = (next: Job) => {
    store.setSetting(JOB_SETTING, JSON.stringify(next));
    job = next;
  };
  const status = () => ({ source: source.kind, job });
  const originalBytes = (id: string, transportId: string) =>
    exported.get(id, transportId)?.bytes;
  const step = (now = new Date()) => {
    if (
      abort.signal.aborted ||
      running ||
      !job ||
      !["queued", "running"].includes(job.state) ||
      (job.retryAt && Date.parse(job.retryAt) > now.getTime()) ||
      // Reading the source again would not free any space.
      (job.error === "CORPUS_RETENTION_RETRY_REQUIRED" &&
        options.cleanup().state === "running")
    )
      return;
    let attempts = job.attempts || 0;
    save({ state: "running", at: now.toISOString(), attempts });
    running = syncCorpusSource({
      ...options,
      signal: abort.signal,
      exportBytes: originalBytes,
      // Only consecutive failures exhaust the retries.
      received: () => {
        attempts = 0;
      },
    })
      .then(() => save({ state: "complete", at: new Date().toISOString() }))
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        const code =
          error instanceof CorpusSourceError
            ? error.message
            : transferFailure(error, "CORPUS_SOURCE_SYNC_FAILED");
        const failureAt = new Date();
        let retryAt: string | null = null;
        if (code === "CORPUS_RETENTION_RETRY_REQUIRED")
          // Cleanup has no date while it waits for an open reading to end.
          retryAt =
            options.cleanup().retryAt ??
            new Date(failureAt.getTime() + CLEANUP_RETRY_MS).toISOString();
        else if (
          attempts < 3 &&
          ["CORPUS_SOURCE_RATE_LIMITED", "CORPUS_SOURCE_UNAVAILABLE"].includes(
            code,
          )
        )
          retryAt = new Date(
            failureAt.getTime() + 2000 * 4 ** attempts,
          ).toISOString();
        const next: Job = retryAt
          ? {
              state: "queued",
              at: failureAt.toISOString(),
              error: code,
              // Waiting for space is not a failure of the source.
              attempts:
                code === "CORPUS_RETENTION_RETRY_REQUIRED"
                  ? attempts
                  : attempts + 1,
              retryAt,
            }
          : { state: "failed", at: failureAt.toISOString(), error: code };
        try {
          save(next);
        } catch {
          job = next;
          console.error("CORPUS_SOURCE_STATUS_WRITE_FAILED");
        }
      })
      .finally(() => {
        running = null;
      });
  };
  const queue = () => {
    if (!running && job?.state !== "queued")
      save({ state: "queued", at: new Date().toISOString() });
    step();
    return status();
  };
  return {
    queue,
    status,
    tick(now = new Date()) {
      const { hour, minute } = localParts(now);
      const today = localDate(now);
      if (
        Number(hour) * 60 + Number(minute) >= 19 * 60 + 30 &&
        store.getSetting(SCHEDULE_SETTING) !== today
      ) {
        store.db.transaction(() => {
          if (!running && job?.state !== "running" && job?.state !== "queued")
            save({ state: "queued", at: now.toISOString() });
          store.setSetting(SCHEDULE_SETTING, today);
        });
      }
      step(now);
    },
    async stop() {
      abort.abort();
      await running;
    },
  };
}

export type CorpusSync = Awaited<ReturnType<typeof createCorpusSync>>;
