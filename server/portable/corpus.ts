import { createHash, randomUUID } from "node:crypto";
import {
  checkedInventory,
  type CorpusSource,
} from "../corpus-sources/source.ts";
import {
  CORPUS_FILE_LIMIT,
  CORPUS_MANIFEST_LIMIT,
  CorpusError,
  requireCorpus,
  sha,
} from "../corpus.ts";
import { localDate, localParts, nextPublication } from "../schedule.ts";
import type { CorpusEntry } from "../../shared/corpus.ts";
import type {
  SqlDatabase,
  SqlExecutor,
  SqlValue,
} from "../portable-db/database.ts";
import type { PortableBlobStore } from "./blobs.ts";
import { advanceInventory, discardInventory } from "./inventory.ts";
import { portablePublications } from "./publications.ts";
import {
  CorpusStorageRetry,
  portableRetention,
  type FailedRun,
} from "./retention.ts";
import {
  indexablePath,
  isIndexed,
  PORTABLE_INDEX_LIMIT,
  portableIndexKind,
  portableIndexRepair,
  readIndex,
  storeIndex,
} from "./search-index.ts";
import {
  insertRows,
  lockedSetting,
  lockSettings,
  setSetting,
  setting,
  type ManifestSource,
  type PortableEntry,
  type PortableRun,
} from "./schema.ts";

export const collectorPartBytes = 2 * 1024 * 1024;
const claimMs = 10 * 60 * 1000;
const reuseBatch = 64;
const collectorIdleMs = 24 * 60 * 60 * 1000;
const nowIso = (date: Date) => date.toISOString();
const newId = () => randomUUID().replaceAll("-", "");
const asRecord = (entry: PortableEntry) =>
  JSON.parse(entry.metadata) as ManifestSource;
type Retry = {
  id: string;
  attempts: number;
  cursorRestarts?: number;
  capacity?: { file: string; bytes: number };
};

async function retryFor(db: SqlExecutor, id: string) {
  const pending = JSON.parse(
    (await setting(db, "retry")) || "null",
  ) as Retry | null;
  return pending?.id === id ? pending : { id, attempts: 0 };
}
// Only consecutive failures exhaust the retries of a run.
async function progressed(tx: SqlExecutor, id: string) {
  const pending = await retryFor(tx, id);
  if (pending.attempts)
    await setSetting(tx, "retry", JSON.stringify({ ...pending, attempts: 0 }));
}
export type PortableSource =
  CorpusSource | { kind: "directory"; identity: string };

export function portableFile(row: PortableEntry): CorpusEntry {
  const file = asRecord(row);
  return {
    libraryId: row.file_id,
    path: row.path,
    transportId: row.fingerprint,
    bytes: Number(row.byte_count),
    mime: file.mime,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
    sha256: row.content_hash!,
    version: Number(row.version_no),
  };
}

function prepareInventory(raw: ManifestSource[]) {
  requireCorpus(raw.length > 0, "INVALID_CORPUS_MANIFEST");
  const entries = checkedInventory(raw).map(
    ({ id, path, revision, modifiedAt, mime, bytes }) => ({
      id,
      path,
      revision,
      modifiedAt,
      mime,
      bytes,
    }),
  );
  const paths = new Set(entries.map(({ path }) => path.normalize("NFC")));
  for (const path of paths) {
    for (
      let slash = path.indexOf("/");
      slash !== -1;
      slash = path.indexOf("/", slash + 1)
    )
      requireCorpus(
        !paths.has(path.slice(0, slash)),
        "DUPLICATE_CORPUS_ID_OR_PATH",
      );
  }
  entries.sort((a, b) => (a.id < b.id ? -1 : Number(a.id !== b.id)));
  const serialized = JSON.stringify(entries);
  requireCorpus(
    new TextEncoder().encode(serialized).length <= CORPUS_MANIFEST_LIMIT,
    "CORPUS_MANIFEST_TOO_LARGE",
  );
  return { entries, hash: sha(serialized) };
}

type Part = {
  storage_key: string;
  byte_count: number;
  part_no: number;
  content_hash: string;
};

export function portableCorpus(
  db: SqlDatabase,
  blobs: PortableBlobStore,
  source: PortableSource,
  options: { fileLimit?: number; clock?: () => Date } = {},
) {
  const clock = options.clock || (() => new Date());
  const storage = portableRetention(db, blobs, options);
  const publications = portablePublications(db);
  const repair = portableIndexRepair(db, storage.open);
  const sourceId = sha(JSON.stringify([source.kind, source.identity]));
  const external = !("inventory" in source);
  const paged = "inventory" in source && source.pagedInventory;
  const fileId = (id: string) =>
    `libfile_${sha(JSON.stringify([sourceId, id]))}`;
  async function run(id: string, tx: SqlExecutor = db) {
    return (
      await tx.query<PortableRun>("SELECT * FROM cahier_runs WHERE id=?", [id])
    )[0];
  }
  async function rows(id: string, tx: SqlExecutor = db) {
    return tx.query<PortableEntry>(
      "SELECT * FROM cahier_entries WHERE run_id=? ORDER BY file_id",
      [id],
    );
  }
  async function find(id: string, path: string) {
    const [entry] = await db.query<PortableEntry>(
      "SELECT * FROM cahier_entries WHERE run_id=? AND path_hash=?",
      [id, sha(path)],
    );
    return entry?.path === path ? entry : undefined;
  }
  async function initialize() {
    await storage.initialize();
    await repair.initialize();
    await db.transaction(async (tx) => {
      const saved = await lockedSetting(tx, "source");
      requireCorpus(!saved || saved === sourceId, "CORPUS_SOURCE_MISMATCH");
      if (!saved) await setSetting(tx, "source", sourceId);
    });
    if (external)
      await db.transaction(async (tx) => {
        const active = await run(await lockedSetting(tx, "active"), tx);
        if (
          active?.stage === "staging" &&
          !(await setting(tx, "collectorActivity"))
        )
          await touchCollector(tx, active.id, new Date(active.created_at));
      });
  }
  async function touchCollector(tx: SqlExecutor, id: string, now: Date) {
    await setSetting(
      tx,
      "collectorActivity",
      JSON.stringify({
        id,
        until: nowIso(new Date(now.getTime() + collectorIdleMs)),
      }),
    );
  }
  async function expireCollector(now: Date) {
    const raw = await setting(db, "collectorActivity");
    if (!raw) return;
    const expired = JSON.parse(raw) as { id: string; until: string };
    if (expired.until > nowIso(now)) return;
    await db.transaction(async (tx) => {
      const active = await lockedSetting(tx, "active");
      if (
        expired.id !== active ||
        raw !== (await setting(tx, "collectorActivity"))
      )
        return;
      await tx.execute(
        "UPDATE cahier_runs SET stage='failed',error_code='CORPUS_COLLECTOR_EXPIRED' WHERE id=? AND stage='staging'",
        [active],
      );
      await storage.markDirty(tx);
      await setSetting(tx, "collectorActivity", "");
    });
  }
  async function queue(now: Date, scheduled = false) {
    if (external) return;
    return db.transaction(async (tx) => {
      const activeId = await lockedSetting(tx, "active");
      const today = localDate(now);
      if (scheduled && (await setting(tx, "lastDailySync")) === today) return;
      if (scheduled) await setSetting(tx, "lastDailySync", today);
      const active = activeId ? await run(activeId, tx) : undefined;
      if (active && ["queued", "staging", "sealing"].includes(active.stage))
        return active.id;
      const id = newId();
      if (paged) await discardInventory(tx);
      await tx.execute(
        "INSERT INTO cahier_runs(id,base_id,stage,created_at) VALUES (?,?,?,?)",
        [id, (await setting(tx, "head")) || null, "queued", nowIso(now)],
      );
      await setSetting(tx, "active", id);
      return id;
    });
  }
  async function inventoryFor(
    id: string,
    hash: string,
    entries: ManifestSource[],
    active: PortableRun,
    tx: SqlExecutor,
  ) {
    const base = active.base_id ? await run(active.base_id, tx) : undefined;
    if (
      base?.inventory_hash === hash &&
      entries.every((entry) => entry.revision || entry.modifiedAt)
    ) {
      await tx.execute("DELETE FROM cahier_runs WHERE id=?", [id]);
      await setSetting(tx, "active", base.id);
      await storage.releaseFailed(tx);
      return base.id;
    }
    await storeInventoryEntries(
      id,
      entries,
      base ? await rows(base.id, tx) : [],
      tx,
    );
    await tx.execute(
      "UPDATE cahier_runs SET inventory_hash=?,stage='staging' WHERE id=?",
      [hash, id],
    );
    return id;
  }
  // Takes over, in short batches, the originals the last failed run received
  // for the same published version. Returns whether another batch may follow.
  async function reuseFailed({ id, claim_id }: PortableRun) {
    const waiting = await storage.failedRun();
    if (!waiting || (waiting.reuse?.run === id && waiting.reuse.complete))
      return false;
    return db.transaction(async (tx) => {
      await lockSettings(tx, "active", "storageReady");
      const active = await run(id, tx);
      requireCorpus(
        (await setting(tx, "active")) === id && active?.claim_id === claim_id,
        "CORPUS_TRANSFER_REPLACED",
      );
      const kept = await storage.failedRun(tx);
      if (!kept || active.stage !== "staging") return false;
      const reuse =
        kept.reuse?.run === id
          ? kept.reuse
          : { run: id, after: "", complete: false };
      if (reuse.complete) return false;
      const failed = await run(kept.id, tx);
      const found =
        failed && (failed.base_id || null) === (active.base_id || null)
          ? await tx.query<PortableEntry & { path_hash: string }>(
              `SELECT e.file_id,e.path_hash,e.path,e.metadata,e.fingerprint,
                f.version_no,f.content_hash,f.storage_key,f.byte_count
               FROM cahier_entries e
               JOIN cahier_entries f ON f.run_id=? AND f.file_id=e.file_id AND f.fingerprint=e.fingerprint
               JOIN cahier_corpus_objects o ON o.storage_key=f.storage_key AND o.state='ready'
               WHERE e.run_id=? AND e.content_hash IS NULL AND f.content_hash IS NOT NULL AND e.file_id>?
               ORDER BY e.file_id LIMIT ${reuseBatch}`,
              [failed.id, id, reuse.after],
            )
          : [];
      const reused = found.filter((entry) => {
        const { revision, modifiedAt } = asRecord(entry);
        return revision || modifiedAt;
      });
      if (reused.length) {
        await tx.execute(
          `DELETE FROM cahier_entries WHERE run_id=? AND file_id IN (${reused.map(() => "?").join(",")})`,
          [id, ...reused.map(({ file_id }) => file_id)],
        );
        await insertEntries(
          tx,
          reused.map((entry) => [
            id,
            entry.file_id,
            entry.path_hash,
            entry.path,
            entry.metadata,
            entry.fingerprint,
            entry.version_no,
            entry.content_hash,
            entry.storage_key,
            entry.byte_count,
          ]),
        );
      }
      await progressed(tx, id);
      const complete = found.length < reuseBatch;
      await setSetting(
        tx,
        "failedRun",
        JSON.stringify({
          ...kept,
          reuse: {
            run: id,
            after: found.at(-1)?.file_id || reuse.after,
            complete,
          },
        } satisfies FailedRun),
      );
      return !complete;
    });
  }
  const insertEntries = (tx: SqlExecutor, entries: SqlValue[][]) =>
    insertRows(
      tx,
      "INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash,storage_key,byte_count)",
      entries,
    );
  async function storeInventoryEntries(
    id: string,
    entries: ManifestSource[],
    previousRows: PortableEntry[],
    tx: SqlExecutor,
  ) {
    const previous = new Map(previousRows.map((file) => [file.file_id, file]));
    await insertEntries(
      tx,
      entries.map((entry) => {
        const uid = fileId(entry.id);
        const fingerprint = sha(JSON.stringify(entry));
        const old = previous.get(uid);
        const reused =
          old?.fingerprint === fingerprint &&
          (entry.revision || entry.modifiedAt)
            ? old
            : undefined;
        const path = entry.path.normalize("NFC");
        return [
          id,
          uid,
          sha(path),
          path,
          JSON.stringify(entry),
          fingerprint,
          reused?.version_no || 0,
          reused?.content_hash || null,
          reused?.storage_key || null,
          reused?.byte_count ?? null,
        ];
      }),
    );
  }
  async function applyInventoryPage(active: PortableRun) {
    return owned(active, async (tx) => {
      const batch = await tx.query<{ item_key: string; metadata: string }>(
        `SELECT item_key,metadata FROM cahier_inventory_scan
         WHERE run_id=? AND kind='file' ORDER BY item_key LIMIT 64`,
        [active.id],
      );
      if (!batch.length) {
        await tx.execute("UPDATE cahier_runs SET stage='staging' WHERE id=?", [
          active.id,
        ]);
        await discardInventory(tx, active.id);
        return true;
      }
      const entries = batch.map(
        ({ metadata }) => JSON.parse(metadata) as ManifestSource,
      );
      const bindings = batch.map(() => "?").join(",");
      const old = active.base_id
        ? await tx.query<PortableEntry>(
            `SELECT * FROM cahier_entries WHERE run_id=? AND file_id IN (${bindings})`,
            [active.base_id, ...entries.map(({ id }) => fileId(id))],
          )
        : [];
      await storeInventoryEntries(active.id, entries, old, tx);
      await tx.execute(
        `DELETE FROM cahier_inventory_scan WHERE run_id=? AND item_key IN (${bindings})`,
        [active.id, ...batch.map(({ item_key }) => item_key)],
      );
      await progressed(tx, active.id);
      return true;
    });
  }
  async function publish(at: Date, requested?: string) {
    return db.transaction(async (tx) => {
      const published = await lockedSetting(tx, "published");
      if (requested === published) {
        const previous = await run(published, tx);
        const [count] = await tx.query<{ files: number }>(
          "SELECT COUNT(*) AS files FROM cahier_entries WHERE run_id=?",
          [published],
        );
        return {
          runId: published,
          publishedAt: previous?.published_at,
          replayed: true,
          files: Number(count.files),
        };
      }
      const pending = requested
        ? await run(requested, tx)
        : (
            await tx.query<PortableRun>(
              "SELECT * FROM cahier_runs WHERE stage='ready' AND release_at<=? ORDER BY created_at DESC,id DESC LIMIT 1",
              [nowIso(at)],
            )
          )[0];
      if (requested)
        requireCorpus(
          pending?.stage === "ready" &&
            (await setting(tx, "head")) === requested,
          "CORPUS_NOT_READY",
        );
      if (!pending) return null;
      const date = nowIso(at);
      await tx.execute(
        requested
          ? "UPDATE cahier_runs SET stage='published',published_at=? WHERE stage='ready'"
          : "UPDATE cahier_runs SET stage='published',published_at=? WHERE stage='ready' AND release_at<=?",
        requested ? [date] : [date, date],
      );
      const event = await publications.remember(tx, {
        ...pending,
        published_at: date,
      });
      await setSetting(tx, "published", pending.id);
      return {
        runId: pending.id,
        publishedAt: date,
        replayed: false,
        files: event.files,
      };
    });
  }
  async function claim(at: Date) {
    return db.transaction(async (tx) => {
      const id = await lockedSetting(tx, "active");
      const active = id ? await run(id, tx) : undefined;
      if (
        !active ||
        !(external
          ? active.stage === "sealing"
          : ["queued", "staging"].includes(active.stage)) ||
        (active.claim_until && active.claim_until > nowIso(at))
      )
        return;
      const claimId = newId();
      await tx.execute(
        "UPDATE cahier_runs SET claim_id=?,claim_until=? WHERE id=?",
        [claimId, nowIso(new Date(at.getTime() + claimMs)), id],
      );
      return { ...active, claim_id: claimId };
    });
  }
  async function owned<T>(
    active: PortableRun,
    fn: (tx: SqlExecutor) => Promise<T>,
  ) {
    return db.transaction(async (tx) => {
      const id = await lockedSetting(tx, "active");
      requireCorpus(
        id === active.id && (await run(id, tx))?.claim_id === active.claim_id,
        "CORPUS_TRANSFER_REPLACED",
      );
      return fn(tx);
    });
  }
  async function recordFile(
    active: PortableRun,
    entry: PortableEntry,
    parts: Part[],
    now: Date,
  ) {
    const key = `originals/${newId()}`;
    const metadata = asRecord(entry);
    const capacity =
      metadata.bytes === null
        ? (await retryFor(db, active.id)).capacity
        : undefined;
    const minimum =
      metadata.bytes ??
      (capacity?.file === entry.file_id ? capacity.bytes : null);
    let reserved = await storage.reserve(
      key,
      minimum ?? CORPUS_FILE_LIMIT,
      now,
      minimum !== null,
    );
    const hash = createHash("sha256");
    const excerpts: Uint8Array[] = [];
    let bytes = 0;
    let capacityError: CorpusError | undefined;
    const indexable = indexablePath(entry.path);
    try {
      const body =
        "open" in source ? await source.open(metadata) : partStream(parts);
      const stream = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, transfer) {
            if (indexable && bytes < PORTABLE_INDEX_LIMIT)
              excerpts.push(chunk.slice(0, PORTABLE_INDEX_LIMIT - bytes));
            bytes += chunk.byteLength;
            requireCorpus(
              bytes <= (metadata.bytes ?? CORPUS_FILE_LIMIT),
              "FILE_SIZE_MISMATCH",
            );
            if (bytes > reserved) {
              try {
                reserved = await storage.extend(key, bytes, clock());
              } catch (error) {
                if (error instanceof CorpusError) capacityError = error;
                throw error;
              }
            }
            hash.update(chunk);
            transfer.enqueue(chunk);
          },
        }),
      );
      await blobs.write(key, stream, metadata.bytes);
      requireCorpus(
        metadata.bytes === null || bytes === metadata.bytes,
        "FILE_SIZE_MISMATCH",
      );
      const digest = hash.digest("hex");
      const kind = portableIndexKind(entry.path);
      const index = indexable
        ? readIndex(Buffer.concat(excerpts), kind, bytes > PORTABLE_INDEX_LIMIT)
        : undefined;
      await owned(active, async (tx) => {
        await storage.complete(tx, key, bytes);
        if (external) await storage.markDirty(tx);
        const prior = (
          await tx.query<PortableEntry>(
            "SELECT * FROM cahier_entries WHERE run_id=? AND file_id=?",
            [active.base_id, entry.file_id],
          )
        )[0];
        if (
          metadata.revision &&
          prior &&
          asRecord(prior).revision === metadata.revision
        )
          requireCorpus(
            prior.content_hash === digest,
            "SOURCE_REVISION_CONTENT_CONFLICT",
          );
        const previous = (
          await tx.query<{ version: number }>(
            `SELECT MAX(e.version_no) version FROM cahier_entries e JOIN cahier_runs r ON r.id=e.run_id
          WHERE e.file_id=? AND r.stage IN ('ready','published')`,
            [entry.file_id],
          )
        )[0];
        const version =
          prior?.content_hash === digest && prior.path === entry.path
            ? prior.version_no
            : Number(previous?.version || 0) + 1;
        if (index && !(await isIndexed(tx, digest, kind, index)))
          await storeIndex(tx, digest, kind, index);
        await progressed(tx, active.id);
        await tx.execute(
          "UPDATE cahier_entries SET version_no=?,content_hash=?,storage_key=?,byte_count=? WHERE run_id=? AND file_id=?",
          [version, digest, key, bytes, active.id, entry.file_id],
        );
      });
    } catch (error) {
      // Only a still-reserved key can be reclaimed after an uncertain SQL acknowledgment.
      await storage.discard(key, now).catch(() => undefined);
      throw capacityError ?? error;
    }
  }
  function partStream(parts: Part[]) {
    let index = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const part = parts[index++];
        if (!part) {
          controller.close();
          return;
        }
        const body = await blobs.open(part.storage_key);
        requireCorpus(body, "CORPUS_PART_MISSING");
        const chunk = new Uint8Array(await new Response(body).arrayBuffer());
        requireCorpus(
          chunk.length === Number(part.byte_count) &&
            sha(chunk) === part.content_hash,
          "CORPUS_PART_INVALID",
        );
        controller.enqueue(chunk);
      },
    });
  }
  async function ready(active: PortableRun, now: Date) {
    return owned(active, async (tx) => {
      requireCorpus(
        ((await setting(tx, "head")) || null) === active.base_id,
        "CORPUS_TRANSFER_REPLACED",
      );
      requireCorpus(
        !(
          await tx.query(
            "SELECT file_id FROM cahier_entries WHERE run_id=? AND content_hash IS NULL LIMIT 1",
            [active.id],
          )
        ).length,
        "CORPUS_INCOMPLETE",
      );
      const release =
        Number(localParts(now).hour) >= 20 ? nowIso(now) : nextPublication(now);
      await tx.execute(
        "UPDATE cahier_runs SET stage='ready',release_at=? WHERE id=?",
        [release, active.id],
      );
      await setSetting(tx, "head", active.id);
      await storage.releaseFailed(tx);
      if (paged) {
        await discardInventory(tx, active.id);
        await setSetting(tx, "retry", "");
      }
    });
  }
  async function scan(adapter: CorpusSource, active: PortableRun) {
    const entries = paged
      ? await advanceInventory(db, paged, active.id, (persist) =>
          owned(active, async (tx) => {
            await persist(tx);
            await progressed(tx, active.id);
          }),
        )
      : await adapter.inventory();
    return entries === null ? null : prepareInventory(entries);
  }
  async function tick(now = clock()) {
    await publish(now);
    if (external) await expireCollector(now);
    const cleaning = await storage.cleanup(now);
    const hour = localParts(now);
    if (Number(hour.hour) * 60 + Number(hour.minute) >= 1170)
      await queue(now, true);
    const active = await claim(now);
    if (!active) return (await repair.step(now)) || cleaning;
    let retrying = false;
    let pendingFile: PortableEntry | undefined;
    try {
      if (active.stage === "queued" && "inventory" in source) {
        if (paged && active.inventory_hash)
          return await applyInventoryPage(active);
        const manifest = await scan(source, active);
        if (!manifest) return true;
        return await owned(active, async (tx) => {
          await setSetting(tx, "retry", "");
          if (paged) {
            const base = active.base_id && (await run(active.base_id, tx));
            if (
              !base ||
              base.inventory_hash !== manifest.hash ||
              manifest.entries.some(
                (entry) => !entry.revision && !entry.modifiedAt,
              )
            ) {
              await tx.execute(
                "UPDATE cahier_runs SET inventory_hash=? WHERE id=?",
                [manifest.hash, active.id],
              );
              return true;
            }
            await discardInventory(tx, active.id);
          }
          const id = await inventoryFor(
            active.id,
            manifest.hash,
            manifest.entries,
            active,
            tx,
          );
          return id === active.id;
        });
      }
      if (await reuseFailed(active)) return true;
      const entry = (
        await db.query<PortableEntry>(
          "SELECT * FROM cahier_entries WHERE run_id=? AND content_hash IS NULL ORDER BY file_id LIMIT 1",
          [active.id],
        )
      )[0];
      if (entry) {
        pendingFile = entry;
        const parts = external
          ? await db.query<Part>(
              "SELECT * FROM cahier_parts WHERE run_id=? AND file_id=? ORDER BY part_no",
              [active.id, entry.file_id],
            )
          : [];
        await recordFile(active, entry, parts, now);
        return true;
      }
      if ("inventory" in source) {
        const manifest = await scan(source, active);
        if (!manifest) return true;
        requireCorpus(
          manifest.hash === active.inventory_hash,
          "SOURCE_CHANGED_REINVENTORY_REQUIRED",
        );
      }
      await ready(active, now);
      await publish(now);
      return false;
    } catch (error) {
      const message =
        error instanceof Error && /^[A-Z0-9_]{3,90}$/.test(error.message)
          ? error.message
          : "CORPUS_SOURCE_SYNC_FAILED";
      retrying = await owned(active, async (tx) => {
        const pending = await retryFor(tx, active.id);
        const cursorRestarts = pending.cursorRestarts ?? 0;
        if (
          paged &&
          message === "CORPUS_SOURCE_CURSOR_REJECTED" &&
          cursorRestarts < 3
        ) {
          await discardInventory(tx, active.id);
          await setSetting(
            tx,
            "retry",
            JSON.stringify({
              ...pending,
              attempts: 0,
              cursorRestarts: cursorRestarts + 1,
            }),
          );
          await tx.execute(
            "UPDATE cahier_runs SET error_code=?,claim_until=? WHERE id=?",
            [
              message,
              nowIso(new Date(now.getTime() + 10_000 * 2 ** cursorRestarts)),
              active.id,
            ],
          );
          return true;
        }
        if (error instanceof CorpusStorageRetry && pendingFile) {
          const until = nowIso(
            new Date(
              now.getTime() +
                Math.max(
                  2000,
                  Math.min(30_000, Date.parse(error.retryAt) - now.getTime()),
                ),
            ),
          );
          if (asRecord(pendingFile).bytes === null)
            await setSetting(
              tx,
              "retry",
              JSON.stringify({
                ...pending,
                capacity: { file: pendingFile.file_id, bytes: error.bytes },
              }),
            );
          await tx.execute(
            "UPDATE cahier_runs SET error_code=?,claim_until=? WHERE id=?",
            [message, until, active.id],
          );
          return true;
        }
        const { attempts } = pending;
        if (
          attempts < 3 &&
          [
            "CORPUS_SOURCE_UNAVAILABLE",
            "CORPUS_SOURCE_RATE_LIMITED",
            "CORPUS_SOURCE_SYNC_FAILED",
          ].includes(message)
        ) {
          const until = nowIso(
            new Date(now.getTime() + 10_000 * 2 ** attempts),
          );
          await setSetting(
            tx,
            "retry",
            JSON.stringify({ ...pending, attempts: attempts + 1 }),
          );
          await tx.execute(
            "UPDATE cahier_runs SET error_code=?,claim_until=? WHERE id=?",
            [message, until, active.id],
          );
          return true;
        }
        await tx.execute(
          "UPDATE cahier_runs SET stage='failed',error_code=? WHERE id=?",
          [message, active.id],
        );
        if (paged) await discardInventory(tx, active.id);
        // Before these stages, the inventory of the run is incomplete.
        if (["staging", "sealing"].includes(active.stage))
          await storage.keepFailed(tx, active.id, now);
        await storage.markDirty(tx);
        return false;
      }).catch(() => false);
      return false;
    } finally {
      await db.execute(
        retrying
          ? "UPDATE cahier_runs SET claim_id=NULL WHERE id=? AND claim_id=?"
          : "UPDATE cahier_runs SET claim_id=NULL,claim_until=NULL WHERE id=? AND claim_id=?",
        [active.id, active.claim_id],
      );
    }
  }
  async function pendingAt(now = clock()) {
    const due = [await storage.pendingAt(now), await repair.pendingAt(now)];
    return due.filter((value) => value !== null).sort()[0] || null;
  }
  async function collectorBegin(input: ManifestSource[], now: Date) {
    requireCorpus(external, "CORPUS_COLLECTOR_DISABLED");
    const manifest = prepareInventory(input);
    requireCorpus(
      manifest.entries.every(({ bytes }) => bytes !== null),
      "INVALID_CORPUS_MANIFEST",
    );
    const complete = ({ stage }: PortableRun) =>
      ["published", "ready", "sealing"].includes(stage);
    const { runId, current } = await db.transaction(async (tx) => {
      const previousId = await lockedSetting(tx, "active");
      const previous = previousId ? await run(previousId, tx) : undefined;
      let id = previousId;
      if (
        !previous ||
        previous.inventory_hash !== manifest.hash ||
        previous.stage === "failed"
      ) {
        requireCorpus(previous?.stage !== "sealing", "CORPUS_COLLECTOR_BUSY");
        id = newId();
        if (previous?.stage === "staging") {
          await tx.execute(
            "UPDATE cahier_runs SET stage='failed',error_code='SOURCE_CHANGED_REINVENTORY_REQUIRED' WHERE id=?",
            [previous.id],
          );
          await storage.markDirty(tx);
        }
        await tx.execute(
          "INSERT INTO cahier_runs(id,base_id,stage,created_at) VALUES (?,?,?,?)",
          [id, (await setting(tx, "head")) || null, "queued", nowIso(now)],
        );
        await setSetting(tx, "active", id);
        id = await inventoryFor(
          id,
          manifest.hash,
          manifest.entries,
          (await run(id, tx))!,
          tx,
        );
      }
      const current = (await run(id, tx))!;
      if (!complete(current)) await touchCollector(tx, id, now);
      return { runId: id, current };
    });
    if (complete(current)) return { runId, missing: [], ready: true };
    while (await reuseFailed(current));
    const counts = await db.query<{ file_id: string; count: number }>(
      "SELECT file_id,COUNT(*) count FROM cahier_parts WHERE run_id=? GROUP BY file_id",
      [runId],
    );
    const offsets = new Map(
      counts.map(({ file_id, count }) => [file_id, Number(count)]),
    );
    return {
      runId,
      ready: false,
      missing: (await rows(runId))
        .filter((row) => !row.content_hash)
        .map((row) => ({
          id: asRecord(row).id,
          fileId: row.file_id,
          nextPart: offsets.get(row.file_id) || 0,
        })),
    };
  }
  async function collectorPart(
    runId: string,
    file: string,
    number: number,
    digest: string,
    data: Uint8Array,
  ) {
    requireCorpus(
      external &&
        /^[a-f0-9]{64}$/.test(digest) &&
        sha(data) === digest &&
        Number.isSafeInteger(number) &&
        number >= 0,
      "CORPUS_PART_INVALID",
    );
    const storageKey = `collector/${newId()}`;
    const now = clock();
    const validate = async (tx: SqlExecutor) => {
      requireCorpus(
        (await lockedSetting(tx, "active")) === runId &&
          (await run(runId, tx))?.stage === "staging",
        "CORPUS_TRANSFER_REPLACED",
      );
      const entry = (
        await tx.query<PortableEntry>(
          "SELECT * FROM cahier_entries WHERE run_id=? AND file_id=?",
          [runId, file],
        )
      )[0];
      requireCorpus(
        entry && !entry.content_hash,
        "CORPUS_FILE_NOT_IN_MANIFEST",
      );
      const total = asRecord(entry).bytes!;
      const expected = Math.min(
        collectorPartBytes,
        total - number * collectorPartBytes,
      );
      requireCorpus(
        expected > 0 && data.length === expected,
        "FILE_SIZE_MISMATCH",
      );
      const parts = await tx.query<Part>(
        "SELECT * FROM cahier_parts WHERE run_id=? AND file_id=? ORDER BY part_no",
        [runId, file],
      );
      if (number < parts.length) {
        requireCorpus(
          parts[number].content_hash === digest,
          "CORPUS_PART_CONFLICT",
        );
        return parts.length;
      }
      requireCorpus(number === parts.length, "CORPUS_PART_OUT_OF_ORDER");
      return null;
    };
    const replay = await db.transaction(async (tx) => {
      const nextPart = await validate(tx);
      await touchCollector(tx, runId, now);
      return nextPart;
    });
    if (replay !== null) return { nextPart: replay };
    await storage.reserve(storageKey, data.length, now);
    try {
      await blobs.write(
        storageKey,
        new Response(data.slice()).body!,
        data.length,
      );
      const outcome = await db.transaction(async (tx) => {
        const existing = await validate(tx);
        if (existing !== null) return { nextPart: existing, reused: true };
        await storage.complete(tx, storageKey, data.length);
        await tx.execute(
          "INSERT INTO cahier_parts(run_id,file_id,part_no,content_hash,storage_key,byte_count) VALUES (?,?,?,?,?,?)",
          [runId, file, number, digest, storageKey, data.length],
        );
        return { nextPart: number + 1, reused: false };
      });
      if (outcome.reused)
        await storage.discard(storageKey, now).catch(() => undefined);
      return { nextPart: outcome.nextPart };
    } catch (error) {
      await storage.discard(storageKey, now).catch(() => undefined);
      throw error;
    }
  }
  async function collectorFinish(runId: string, files: ManifestSource[]) {
    requireCorpus(external, "CORPUS_COLLECTOR_DISABLED");
    const { hash } = prepareInventory(files);
    await db.transaction(async (tx) => {
      requireCorpus(
        (await lockedSetting(tx, "active")) === runId,
        "CORPUS_TRANSFER_REPLACED",
      );
      const active = await run(runId, tx);
      requireCorpus(
        active?.inventory_hash === hash,
        "SOURCE_CHANGED_REINVENTORY_REQUIRED",
      );
      if (["ready", "published", "sealing"].includes(active.stage)) return;
      requireCorpus(active.stage === "staging", "CORPUS_TRANSFER_REPLACED");
      const parts = await tx.query<{ file_id: string; bytes: number }>(
        "SELECT file_id,SUM(byte_count) bytes FROM cahier_parts WHERE run_id=? GROUP BY file_id",
        [runId],
      );
      const bytes = new Map(
        parts.map(({ file_id, bytes }) => [file_id, Number(bytes)]),
      );
      requireCorpus(
        (await rows(runId, tx)).every(
          (entry) =>
            entry.content_hash ||
            (bytes.get(entry.file_id) || 0) === asRecord(entry).bytes,
        ),
        "CORPUS_INCOMPLETE",
      );
      await tx.execute("UPDATE cahier_runs SET stage='sealing' WHERE id=?", [
        runId,
      ]);
      await setSetting(tx, "collectorActivity", "");
    });
    return { runId, queued: true };
  }
  return {
    initialize,
    storage,
    queue,
    run,
    rows,
    find,
    publish,
    publications,
    tick,
    pendingAt,
    collectorBegin,
    collectorPart,
    collectorFinish,
  };
}
