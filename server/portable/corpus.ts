import { createHash, randomUUID } from "node:crypto";
import {
  checkedInventory,
  type CorpusSource,
} from "../corpus-sources/source.ts";
import {
  CORPUS_FILE_LIMIT,
  CORPUS_MANIFEST_LIMIT,
  requireCorpus,
  sha,
} from "../corpus.ts";
import { localDate, localParts, nextPublication } from "../schedule.ts";
import { extractLinks } from "../document-links.ts";
import { fold } from "../../shared/search.ts";
import type { CorpusEntry } from "../../shared/corpus.ts";
import type {
  SqlDatabase,
  SqlExecutor,
  SqlValue,
} from "../portable-db/database.ts";
import type { PortableBlobStore } from "./blobs.ts";
import {
  lockedSetting,
  setSetting,
  setting,
  type ManifestSource,
  type PortableEntry,
  type PortableRun,
} from "./schema.ts";

export const collectorPartBytes = 2 * 1024 * 1024;
const claimMs = 10 * 60 * 1000;
const indexLimit = 256 * 1024;
const nowIso = (date: Date) => date.toISOString();
const newId = () => randomUUID().replaceAll("-", "");
const asRecord = (entry: PortableEntry) =>
  JSON.parse(entry.metadata) as ManifestSource;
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

export const terms = (text: string) => [
  ...new Set(fold(text).match(/[\p{L}\p{N}]+/gu) || []),
];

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

async function insertRows(
  db: SqlExecutor,
  statement: string,
  rows: SqlValue[][],
) {
  for (let offset = 0; offset < rows.length; offset += 8) {
    const batch = rows.slice(offset, offset + 8);
    const bindings = batch
      .map((row) => `(${row.map(() => "?").join(",")})`)
      .join(",");
    await db.execute(`${statement} VALUES ${bindings}`, batch.flat());
  }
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
) {
  const sourceId = sha(JSON.stringify([source.kind, source.identity]));
  const external = !("inventory" in source);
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
  async function initialize() {
    await db.transaction(async (tx) => {
      const saved = await lockedSetting(tx, "source");
      requireCorpus(!saved || saved === sourceId, "CORPUS_SOURCE_MISMATCH");
      if (!saved) await setSetting(tx, "source", sourceId);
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
      return base.id;
    }
    const previous = new Map(
      (base ? await rows(base.id, tx) : []).map((file) => [file.file_id, file]),
    );
    await insertRows(
      tx,
      "INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash,storage_key,byte_count)",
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
    await tx.execute(
      "UPDATE cahier_runs SET inventory_hash=?,stage='staging' WHERE id=?",
      [hash, id],
    );
    return id;
  }
  async function publish(at: Date, requested?: string) {
    return db.transaction(async (tx) => {
      const published = await lockedSetting(tx, "published");
      if (requested === published) {
        const previous = await run(published, tx);
        return {
          runId: published,
          publishedAt: previous?.published_at,
          replayed: true,
          files: (await rows(published, tx)).length,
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
      await setSetting(tx, "published", pending.id);
      return {
        runId: pending.id,
        publishedAt: date,
        replayed: false,
        files: (await rows(pending.id, tx)).length,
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
    body: ReadableStream<Uint8Array>,
  ) {
    const key = `originals/${newId()}`;
    const metadata = asRecord(entry);
    const hash = createHash("sha256");
    const excerpts: Uint8Array[] = [];
    let bytes = 0;
    const indexable = /\.(md|markdown|txt|csv|json|jsonl|html|htm)$/i.test(
      entry.path,
    );
    const stream = body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, transfer) {
          if (indexable && bytes < indexLimit)
            excerpts.push(chunk.slice(0, indexLimit - bytes));
          bytes += chunk.byteLength;
          requireCorpus(
            bytes <= (metadata.bytes ?? CORPUS_FILE_LIMIT),
            "FILE_SIZE_MISMATCH",
          );
          hash.update(chunk);
          transfer.enqueue(chunk);
        },
      }),
    );
    try {
      await blobs.write(key, stream, metadata.bytes);
      requireCorpus(
        metadata.bytes === null || bytes === metadata.bytes,
        "FILE_SIZE_MISMATCH",
      );
      const digest = hash.digest("hex");
      const text = new TextDecoder().decode(Buffer.concat(excerpts));
      const indexed = text.replace(/<[^>]*>/g, " ");
      const linkKind = Number(/\.html?$/i.test(entry.path));
      const links = indexable ? extractLinks(text, linkKind === 1) : [];
      await owned(active, async (tx) => {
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
        if (
          indexable &&
          !(
            await tx.query(
              "SELECT content_hash FROM cahier_search WHERE content_hash=?",
              [digest],
            )
          ).length
        ) {
          await tx.execute(
            "INSERT INTO cahier_search(content_hash,body) VALUES (?,?)",
            [digest, indexed],
          );
          await insertRows(
            tx,
            "INSERT INTO cahier_terms(term_hash,content_hash)",
            terms(indexed).map((token) => [sha(token), digest]),
          );
        }
        if (
          links.length &&
          !(
            await tx.query(
              "SELECT link_hash FROM cahier_links WHERE content_hash=? AND kind=? LIMIT 1",
              [digest, linkKind],
            )
          ).length
        )
          await insertRows(
            tx,
            "INSERT INTO cahier_links(content_hash,kind,link_hash,href)",
            links.map((href) => [digest, linkKind, sha(href), href]),
          );
        await tx.execute(
          "UPDATE cahier_entries SET version_no=?,content_hash=?,storage_key=?,byte_count=? WHERE run_id=? AND file_id=?",
          [version, digest, key, bytes, active.id, entry.file_id],
        );
      });
    } catch (error) {
      // The SQL acknowledgement can be lost after a successful commit.
      const recorded = await db
        .query("SELECT run_id FROM cahier_entries WHERE storage_key=?", [key])
        .catch(() => null);
      if (recorded && !recorded.length)
        await blobs.remove(key).catch(() => undefined);
      throw error;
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
    });
  }
  async function tick(now = new Date()) {
    await publish(now);
    const hour = localParts(now);
    if (Number(hour.hour) * 60 + Number(hour.minute) >= 1170)
      await queue(now, true);
    const active = await claim(now);
    if (!active) return false;
    let retrying = false;
    try {
      if (active.stage === "queued" && "inventory" in source) {
        const manifest = prepareInventory(await source.inventory());
        return await owned(
          active,
          async (tx) =>
            (await inventoryFor(
              active.id,
              manifest.hash,
              manifest.entries,
              active,
              tx,
            )) === active.id,
        );
      }
      const entry = (
        await db.query<PortableEntry>(
          "SELECT * FROM cahier_entries WHERE run_id=? AND content_hash IS NULL ORDER BY file_id LIMIT 1",
          [active.id],
        )
      )[0];
      if (entry) {
        const parts = external
          ? await db.query<Part>(
              "SELECT * FROM cahier_parts WHERE run_id=? AND file_id=? ORDER BY part_no",
              [active.id, entry.file_id],
            )
          : [];
        const body =
          "open" in source
            ? await source.open(asRecord(entry))
            : partStream(parts);
        await recordFile(active, entry, body);
        for (const part of parts) {
          const removed = await blobs.remove(part.storage_key).then(
            () => true,
            () => false,
          );
          if (removed)
            await db.execute(
              "DELETE FROM cahier_parts WHERE run_id=? AND file_id=? AND part_no=?",
              [active.id, entry.file_id, part.part_no],
            );
        }
        return true;
      }
      if ("inventory" in source)
        requireCorpus(
          prepareInventory(await source.inventory()).hash ===
            active.inventory_hash,
          "SOURCE_CHANGED_REINVENTORY_REQUIRED",
        );
      await ready(active, now);
      await publish(now);
      return false;
    } catch (error) {
      const message =
        error instanceof Error && /^[A-Z0-9_]{3,90}$/.test(error.message)
          ? error.message
          : "CORPUS_SOURCE_SYNC_FAILED";
      retrying = await owned(active, async (tx) => {
        const pending = JSON.parse((await setting(tx, "retry")) || "null") as {
          id: string;
          attempts: number;
        } | null;
        const attempts = pending?.id === active.id ? pending.attempts : 0;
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
            JSON.stringify({ id: active.id, attempts: attempts + 1 }),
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
  async function collectorBegin(input: ManifestSource[], now: Date) {
    requireCorpus(external, "CORPUS_COLLECTOR_DISABLED");
    const manifest = prepareInventory(input);
    requireCorpus(
      manifest.entries.every(({ bytes }) => bytes !== null),
      "INVALID_CORPUS_MANIFEST",
    );
    return db.transaction(async (tx) => {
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
        if (previous?.stage === "staging")
          await tx.execute(
            "UPDATE cahier_runs SET stage='failed',error_code='SOURCE_CHANGED_REINVENTORY_REQUIRED' WHERE id=?",
            [previous.id],
          );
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
      const complete = ["published", "ready", "sealing"].includes(
        current.stage,
      );
      if (complete) return { runId: id, missing: [], ready: true };
      const counts = await tx.query<{ file_id: string; count: number }>(
        "SELECT file_id,COUNT(*) count FROM cahier_parts WHERE run_id=? GROUP BY file_id",
        [id],
      );
      const offsets = new Map(
        counts.map(({ file_id, count }) => [file_id, Number(count)]),
      );
      return {
        runId: id,
        ready: false,
        missing: (await rows(id, tx))
          .filter((row) => !row.content_hash)
          .map((row) => ({
            id: asRecord(row).id,
            fileId: row.file_id,
            nextPart: offsets.get(row.file_id) || 0,
          })),
      };
    });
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
    // Validate the active run before accepting any bytes.
    requireCorpus(
      (await setting(db, "active")) === runId &&
        (await run(runId))?.stage === "staging",
      "CORPUS_TRANSFER_REPLACED",
    );
    await blobs.write(
      storageKey,
      new Response(data.slice()).body!,
      data.length,
    );
    try {
      const outcome = await db.transaction(async (tx) => {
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
          return { nextPart: parts.length, reused: true };
        }
        requireCorpus(number === parts.length, "CORPUS_PART_OUT_OF_ORDER");
        await tx.execute(
          "INSERT INTO cahier_parts(run_id,file_id,part_no,content_hash,storage_key,byte_count) VALUES (?,?,?,?,?,?)",
          [runId, file, number, digest, storageKey, data.length],
        );
        return { nextPart: number + 1, reused: false };
      });
      if (outcome.reused) await blobs.remove(storageKey).catch(() => undefined);
      return { nextPart: outcome.nextPart };
    } catch (error) {
      const attached = await db
        .query("SELECT run_id FROM cahier_parts WHERE storage_key=?", [
          storageKey,
        ])
        .catch(() => null);
      if (attached && !attached.length)
        await blobs.remove(storageKey).catch(() => undefined);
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
    });
    return { runId, queued: true };
  }
  return {
    initialize,
    queue,
    run,
    rows,
    publish,
    tick,
    collectorBegin,
    collectorPart,
    collectorFinish,
  };
}
