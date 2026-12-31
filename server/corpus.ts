import { comparePaths } from "../shared/collation.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Store } from "./archive.ts";
import {
  initializeProgressCounters,
  corpusProgress,
} from "./corpus-counters.ts";
import { localDate, localParts, nextPublication } from "./schedule.ts";
import { fold, fileFormat, type SearchOptions } from "../shared/search.ts";
import {
  composed,
  isCorpusRoot,
  isRootArchive,
  type CorpusFile,
  type CorpusEntry,
  type CorpusReceipt,
} from "../shared/corpus.ts";

export const CORPUS_FILE_LIMIT = 256 * 1024 * 1024;
// Cloudflare refuses larger request bodies on the Free plan.
export const CORPUS_UPLOAD_LIMIT = 100_000_000;
export const CORPUS_MANIFEST_LIMIT = 12 * 1024 * 1024;
export const sha = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
export class CorpusError extends Error {}
export function requireCorpus(value: unknown, code: string): asserts value {
  if (!value) throw new CorpusError(code);
}
export function safeCorpusPath(path: string) {
  return (
    path.length > 0 &&
    path.length <= 2000 &&
    !path.startsWith("/") &&
    // eslint-disable-next-line no-control-regex -- Reject control characters in corpus paths.
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((p) => !!p && p !== "." && p !== "..")
  );
}
const fileSchema = z.object({
  libraryId: z.string().regex(/^libfile_[a-zA-Z0-9]+$/),
  path: z.string().refine(safeCorpusPath),
  transportId: z.string().min(1).max(200),
  revision: z
    .string()
    .regex(/^[1-9]\d{0,14}$/)
    .nullable(),
  bytes: z.number().int().min(0).max(CORPUS_FILE_LIMIT),
  modifiedAt: z.string().datetime({ offset: true }).nullable(),
  mime: z.string().max(200).nullable(),
});
const sourceFileSchema = fileSchema.extend({
  revision: z.string().min(1).max(2048).nullable(),
});

function uniqueFiles(files: CorpusFile[]) {
  files.sort((a, b) => a.libraryId.localeCompare(b.libraryId));
  requireCorpus(
    new Set(files.map((f) => f.libraryId)).size === files.length &&
      new Set(files.map((f) => f.path.normalize("NFC"))).size === files.length,
    "DUPLICATE_CORPUS_ID_OR_PATH",
  );
  return files;
}

export function parseCorpusManifest(
  raw: unknown,
  folderId?: string,
  folderPath?: string,
) {
  const result = z
    .object({
      schema_version: z.literal(3),
      folder: z.object({
        id: z.string().regex(/^[a-f0-9]{32}$/),
        path: z.string().refine(isCorpusRoot),
      }),
      complete: z.literal(true),
      files: z.array(fileSchema).min(1).max(20000),
    })
    .safeParse(raw);
  requireCorpus(result.success, "INVALID_CORPUS_MANIFEST");
  requireCorpus(
    (!folderId || result.data.folder.id === folderId) &&
      (!folderPath || result.data.folder.path === folderPath),
    "INVALID_CORPUS_MANIFEST",
  );
  return { ...result.data, files: uniqueFiles(result.data.files) };
}
function siteManifest(raw: unknown, folderId?: string, folderPath?: string) {
  const manifest = parseCorpusManifest(raw, folderId, folderPath);
  return {
    ...manifest,
    files: manifest.files.filter((f) => !isRootArchive(f.path)),
  };
}

function sourceManifest(raw: unknown, sourceId: string) {
  const parsed = z
    .object({
      schema_version: z.literal(4),
      sourceId: z.literal(sourceId),
      complete: z.literal(true),
      files: z.array(sourceFileSchema).min(1).max(20000),
    })
    .safeParse(raw);
  requireCorpus(parsed.success, "INVALID_CORPUS_MANIFEST");
  const files = uniqueFiles(parsed.data.files);
  const paths = new Set(files.map((file) => file.path.normalize("NFC")));
  for (const path of paths) {
    for (
      let end = path.indexOf("/");
      end !== -1;
      end = path.indexOf("/", end + 1)
    )
      requireCorpus(
        !paths.has(path.slice(0, end)),
        "DUPLICATE_CORPUS_ID_OR_PATH",
      );
  }
  return { ...parsed.data, files };
}
export type CorpusUpload = {
  path: string;
  bytes: number;
  sha256: string;
  mime?: string;
};
export type CorpusUploadLot = {
  files: CorpusUpload[];
  remove?: string[];
  // The lot describes the whole corpus: received files it omits are removed.
  complete?: boolean;
};
const uploadTransport = (sha256: string) => `file_upload_${sha256}`;
const uploadedDigest = (file: CorpusFile) =>
  file.transportId.slice(uploadTransport("").length);
type EntryRow = {
  library_id: string;
  path: string;
  metadata: string;
  fingerprint: string;
  sha256: string | null;
  version: number;
};
type Run = {
  id: string;
  base: string | null;
  manifest_hash: string;
  state: string;
  created_at: string;
  release_at: string | null;
  receipt: string | null;
  published_at: string | null;
};
const fingerprint = (f: CorpusFile) => sha(JSON.stringify(f));
export function createCorpus(
  store: Store,
  source?: string | { sourceId: string },
  options: { folderPath?: string; linkRoots?: readonly string[] } = {},
) {
  const db = store.db;
  const legacy = typeof source !== "object";
  const parseManifest =
    typeof source === "object"
      ? (raw: unknown) => sourceManifest(raw, source.sourceId)
      : (raw: unknown) => siteManifest(raw, source, options.folderPath);
  const rootsSetting = "corpusLinkRoots";
  const savedLinkRoots = () =>
    JSON.parse(store.getSetting(rootsSetting) || "[]") as string[];
  const linkRoots = (): readonly string[] => [
    ...new Set([
      ...(options.linkRoots || []),
      ...(options.folderPath ? [options.folderPath] : []),
      ...savedLinkRoots(),
    ]),
  ];
  const visible = (path: string) => !legacy || !isRootArchive(path);
  const canReuse = (file: CorpusFile) =>
    Boolean(file.modifiedAt || (!legacy && file.revision));
  db.exec(`CREATE TABLE IF NOT EXISTS corpus_runs (
    id TEXT PRIMARY KEY, base TEXT, manifest_hash TEXT NOT NULL, state TEXT NOT NULL,
    created_at TEXT NOT NULL, release_at TEXT, receipt TEXT, published_at TEXT);
    CREATE TABLE IF NOT EXISTS corpus_entries (
    run_id TEXT NOT NULL REFERENCES corpus_runs(id), library_id TEXT NOT NULL,
    path TEXT NOT NULL, metadata TEXT NOT NULL, fingerprint TEXT NOT NULL,
    sha256 TEXT, version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(run_id,library_id), UNIQUE(run_id,path));
    CREATE TABLE IF NOT EXISTS corpus_pruned_content (
      sha256 TEXT PRIMARY KEY, pruned_at TEXT NOT NULL, bytes INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS corpus_content_reuse ON corpus_entries(library_id,fingerprint);
    CREATE INDEX IF NOT EXISTS corpus_content_hash ON corpus_entries(sha256);
    CREATE INDEX IF NOT EXISTS corpus_content_versions ON corpus_entries(library_id,version);
    DROP INDEX IF EXISTS corpus_paths;`); // UNIQUE(run_id,path) already supplies this index.
  initializeProgressCounters(db);
  const run = (id: string) => {
    const r = db.prepare<Run>("SELECT * FROM corpus_runs WHERE id=?").get(id);
    requireCorpus(r, "CORPUS_RUN_NOT_FOUND");
    return r;
  };
  const head = () => store.getSetting("corpusHead");
  const published = () => store.getSetting("corpusPublished");
  function entry(runId: string, id: string) {
    const e = db
      .prepare<EntryRow>(
        "SELECT * FROM corpus_entries WHERE run_id=? AND library_id=?",
      )
      .get(runId, id);
    requireCorpus(e, "CORPUS_FILE_NOT_IN_MANIFEST");
    return e;
  }
  function status(id?: string, offset = 0) {
    const r = id ? run(id) : null;
    const counts = r ? corpusProgress(db, r.id) : null;
    return {
      run: r,
      counts,
      head: head(),
      published: published(),
      missing: r
        ? db
            .prepare<{ library_id: string; metadata: string }>(
              "SELECT library_id,metadata FROM corpus_entries WHERE run_id=? AND sha256 IS NULL ORDER BY library_id LIMIT 100 OFFSET ?",
            )
            .all(r.id, offset)
            .map((e) => JSON.parse(e.metadata) as CorpusFile)
        : [],
    };
  }
  // additive: the caller changes only files whose digest is in transportId, so
  // any stored content with the same fingerprint is known to be identical.
  function begin(raw: unknown, now = new Date(), additive = false) {
    const m = parseManifest(raw),
      digest = sha(JSON.stringify(m));
    const rememberRoot = () => {
      if (!("folder" in m) || options.folderPath) return;
      const saved = savedLinkRoots();
      if (!saved.includes(m.folder.path))
        store.setSetting(
          rootsSetting,
          JSON.stringify([...saved, m.folder.path]),
        );
    };
    const base = head(),
      id = sha(JSON.stringify([base, digest]));
    if (
      base &&
      run(base).manifest_hash === digest &&
      (additive || m.files.every(canReuse))
    ) {
      rememberRoot();
      return status(base);
    }
    if (db.prepare("SELECT id FROM corpus_runs WHERE id=?").get(id)) {
      rememberRoot();
      return status(id);
    }
    db.transaction(() => {
      rememberRoot();
      db.prepare(
        "INSERT INTO corpus_runs(id,base,manifest_hash,state,created_at) VALUES (?,?,?,'staging',?)",
      ).run(id, base, digest, now.toISOString());
      const previous = new Map(
        base
          ? db
              .prepare<EntryRow>("SELECT * FROM corpus_entries WHERE run_id=?")
              .all(base)
              .map((e) => [e.library_id, e])
          : [],
      );
      const pruned = new Set(
        db
          .prepare<{ sha256: string }>(
            "SELECT sha256 FROM corpus_pruned_content",
          )
          .all()
          .map((p) => p.sha256),
      );
      const rows: (string | number | null)[][] = [];
      for (const f of m.files) {
        const prior = previous.get(f.libraryId);
        if (prior && legacy) {
          const p = JSON.parse(prior.metadata) as CorpusFile;
          requireCorpus(
            !(
              f.revision &&
              p.revision &&
              BigInt(f.revision) < BigInt(p.revision)
            ) &&
              !(
                f.modifiedAt &&
                p.modifiedAt &&
                Date.parse(f.modifiedAt) < Date.parse(p.modifiedAt)
              ),
            "STALE_SOURCE_METADATA",
          );
          if (f.revision && p.revision === f.revision)
            requireCorpus(
              f.transportId === p.transportId && f.bytes === p.bytes,
              "SOURCE_REVISION_CONFLICT",
            );
        }
        const fp = fingerprint(f);
        // A null Library version is not an invented revision. Reuse requires
        // stable transport identity, size, path and an actual source timestamp.
        const old =
          additive || canReuse(f)
            ? prior?.fingerprint === fp &&
              prior.sha256 &&
              !pruned.has(prior.sha256)
              ? prior
              : db
                  .prepare<EntryRow>(
                    "SELECT * FROM corpus_entries WHERE library_id=? AND fingerprint=? AND sha256 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=corpus_entries.sha256) ORDER BY rowid DESC LIMIT 1",
                  )
                  .get(f.libraryId, fp)
            : undefined;
        rows.push([
          f.libraryId,
          f.path,
          JSON.stringify(f),
          fp,
          old?.sha256 ?? null,
          old?.version ?? 0,
        ]);
      }
      // Bounded JSON batches avoid thousands of JS/SQLite calls. Progress is
      // initialized after insertion so its trigger does not rewrite a row per file.
      for (let offset = 0; offset < rows.length; offset += 32)
        db.prepare(
          `INSERT INTO corpus_entries(run_id,library_id,path,metadata,fingerprint,sha256,version)
          SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]') FROM json_each(?)`,
        ).run(id, JSON.stringify(rows.slice(offset, offset + 32)));
      db.prepare("INSERT INTO corpus_progress VALUES (?,?,?)").run(
        id,
        rows.length,
        rows.filter((row) => row[4] !== null).length,
      );
    });
    return status(id);
  }
  const entries = (runId: string) =>
    db
      .prepare<EntryRow>("SELECT * FROM corpus_entries WHERE run_id=?")
      .all(runId);
  function uploadManifest(files: CorpusFile[]) {
    requireCorpus(typeof source === "string", "CORPUS_FOLDER_NOT_CONFIGURED");
    // Uploads have no source folder of their own when no Library was received.
    const path = options.folderPath ?? savedLinkRoots().at(-1) ?? "/";
    return {
      schema_version: 3,
      folder: { id: source, path },
      complete: true,
      files,
    };
  }
  const uploadRunSetting = "corpusUploadRun";
  function removedBy(r: Run, present: EntryRow[]) {
    const kept = new Set(present.map((e) => e.library_id));
    return (r.base ? entries(r.base) : [])
      .filter((e) => visible(e.path) && !kept.has(e.library_id))
      .map((e) => e.path)
      .sort();
  }
  // Merge a lot with the latest received corpus. Files it does not mention stay
  // in place unless it is complete or removes them by name.
  function beginUploads(
    { files: uploads, remove = [], complete = false }: CorpusUploadLot,
    now = new Date(),
  ) {
    requireCorpus(
      uploads.length + remove.length > 0 &&
        !(complete && remove.length) &&
        uploads.every((f) => !isRootArchive(f.path)),
      "INVALID_CORPUS_UPLOAD",
    );
    const key = (path: string) => path.normalize("NFC");
    requireCorpus(
      new Set(uploads.map((f) => key(f.path))).size === uploads.length,
      "DUPLICATE_CORPUS_ID_OR_PATH",
    );
    const base = head();
    const current = new Map(
      (base ? entries(base) : []).map((e) => [
        key(e.path),
        { sha256: e.sha256, file: JSON.parse(e.metadata) as CorpusFile },
      ]),
    );
    const listed = new Set(uploads.map((f) => key(f.path)));
    for (const path of remove.map(key)) {
      requireCorpus(
        current.has(path) && !listed.has(path),
        "CORPUS_REMOVAL_NOT_FOUND",
      );
      current.delete(path);
    }
    if (complete)
      for (const path of current.keys())
        if (!listed.has(path)) current.delete(path);
    for (const { path, bytes, sha256, mime } of uploads) {
      const prior = current.get(key(path));
      if (prior?.sha256 === sha256) continue;
      current.set(key(path), {
        sha256,
        file: {
          libraryId:
            prior?.file.libraryId ??
            `libfile_upload${sha(key(path)).slice(0, 32)}`,
          path: prior?.file.path ?? path,
          transportId: uploadTransport(sha256),
          // An upload carries no source revision or date. Do not invent them.
          revision: null,
          modifiedAt: null,
          bytes,
          mime: mime ?? prior?.file.mime ?? null,
        },
      });
    }
    const started = begin(
      uploadManifest([...current.values()].map((e) => e.file)),
      now,
      true,
    );
    requireCorpus(started.run, "CORPUS_RUN_NOT_FOUND");
    const { id, state } = started.run;
    const present = entries(id);
    if (state === "staging") store.setSetting(uploadRunSetting, id);
    const removed = state === "staging" ? removedBy(started.run, present) : [];
    return {
      runId: id,
      state,
      counts: started.counts,
      removedCount: removed.length,
      removed: removed.slice(0, 100),
      missing: present
        .filter((e) => !e.sha256)
        .map((e) => {
          const file = JSON.parse(e.metadata) as CorpusFile;
          const { libraryId, path, bytes } = file;
          return { libraryId, path, bytes, sha256: uploadedDigest(file) };
        }),
    };
  }
  function awaitingUpload(runId: string, libraryId: string) {
    requireCorpus(run(runId).state === "staging", "CORPUS_RUN_CLOSED");
    const file = JSON.parse(entry(runId, libraryId).metadata) as CorpusFile;
    requireCorpus(
      file.transportId.startsWith(uploadTransport("")),
      "CORPUS_FILE_NOT_IN_MANIFEST",
    );
    return { file, sha256: uploadedDigest(file) };
  }
  function commitUploads(runId: string, removed = 0, now = new Date()) {
    const r = run(runId);
    // A Library transfer needs its own second inventory. Accept only a lot.
    requireCorpus(
      r.receipt || store.getSetting(uploadRunSetting) === runId,
      "CORPUS_UPLOAD_RUN_REQUIRED",
    );
    const present = entries(runId);
    requireCorpus(
      r.receipt || removedBy(r, present).length === removed,
      "CORPUS_REMOVALS_NOT_CONFIRMED",
    );
    return commit(
      runId,
      uploadManifest(present.map((e) => JSON.parse(e.metadata) as CorpusFile)),
      now,
    );
  }
  // Latest received inventory, published or not: the base of the next lot.
  function receivedFiles(offset = 0) {
    const id = head();
    const files = (id ? entries(id) : [])
      .filter((e) => visible(e.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    return {
      total: files.length,
      files: files.slice(offset, offset + 500).map((e) => ({
        path: e.path,
        bytes: (JSON.parse(e.metadata) as CorpusFile).bytes,
        sha256: e.sha256,
      })),
    };
  }
  function expected(runId: string, id: string, after: unknown) {
    requireCorpus(run(runId).state === "staging", "CORPUS_RUN_CLOSED");
    const e = entry(runId, id);
    const parsed = (legacy ? fileSchema : sourceFileSchema).safeParse(after);
    requireCorpus(
      parsed.success && fingerprint(parsed.data) === e.fingerprint,
      "SOURCE_CHANGED_REINVENTORY_REQUIRED",
    );
    return JSON.parse(e.metadata) as CorpusFile;
  }
  function received(runId: string, id: string, after: unknown, hash: string) {
    requireCorpus(/^[a-f0-9]{64}$/.test(hash), "INVALID_SHA256");
    expected(runId, id, after);
    const previous = entry(runId, id);
    requireCorpus(
      !previous.sha256 || previous.sha256 === hash,
      "SOURCE_CONTENT_CONFLICT",
    );
    if (previous.sha256) return { libraryId: id, sha256: hash, received: true };
    const metadata = JSON.parse(previous.metadata) as CorpusFile;
    if (metadata.revision) {
      const known = db
        .prepare<EntryRow>(
          "SELECT * FROM corpus_entries WHERE library_id=? AND sha256 IS NOT NULL AND run_id<>?",
        )
        .all(id, runId);
      requireCorpus(
        known.every(
          (e) =>
            JSON.parse(e.metadata).revision !== metadata.revision ||
            e.sha256 === hash,
        ),
        "SOURCE_REVISION_CONTENT_CONFLICT",
      );
    }
    db.prepare(
      "UPDATE corpus_entries SET sha256=? WHERE run_id=? AND library_id=?",
    ).run(hash, runId, id);
    return { libraryId: id, sha256: hash, received: true };
  }
  function commit(id: string, after: unknown, now = new Date()) {
    const r = run(id);
    if (r.receipt)
      return {
        ...JSON.parse(r.receipt),
        replayed: true,
        notify: false,
      } as CorpusReceipt;
    requireCorpus(
      r.base === head(),
      "CORPUS_BASE_CHANGED_REINVENTORY_REQUIRED",
    );
    requireCorpus(
      sha(JSON.stringify(parseManifest(after))) === r.manifest_hash,
      "SOURCE_CHANGED_REINVENTORY_REQUIRED",
    );
    const entries = db
      .prepare<EntryRow>("SELECT * FROM corpus_entries WHERE run_id=?")
      .all(id);
    requireCorpus(
      entries.every((e) => e.sha256),
      "CORPUS_INCOMPLETE",
    );
    // Removals change the visible snapshot too, while old originals remain available.
    const previous = new Map(
      r.base
        ? db
            .prepare<EntryRow>("SELECT * FROM corpus_entries WHERE run_id=?")
            .all(r.base)
            .map((e) => [e.library_id, e])
        : [],
    );
    const present = new Set(entries.map((e) => e.library_id));
    let changed = [...previous.values()].filter(
      (e) => visible(e.path) && !present.has(e.library_id),
    ).length;
    const releaseAt =
      Number(localParts(now).hour) >= 20
        ? now.toISOString()
        : nextPublication(now);
    const receipt: CorpusReceipt = {
      runId: id,
      completedAt: now.toISOString(),
      releaseAt,
      files: entries.length,
      changed: 0,
      published: false,
      replayed: false,
      notify: false,
    };
    db.transaction(() => {
      const versions: [string, number][] = [];
      for (const e of entries) {
        const old = previous.get(e.library_id);
        if (old && old.sha256 === e.sha256 && old.path === e.path) {
          if (e.version !== old.version)
            versions.push([e.library_id, old.version]);
          continue;
        }
        const legacyId = sha(`library/${e.library_id}`).slice(0, 24);
        const legacy = !old ? store.document(legacyId, undefined, true) : null;
        const legacySha = legacy?.body ? sha(Buffer.from(legacy.body)) : null;
        const historicalVersion =
          db
            .prepare<{ version: number | null }>(
              "SELECT max(version) version FROM corpus_entries WHERE library_id=?",
            )
            .get(e.library_id)!.version || 0;
        const same = !old && legacySha === e.sha256;
        if (!same) changed++;
        const version =
          Math.max(old?.version ?? legacy?.version ?? 0, historicalVersion) +
          (same ? 0 : 1);
        if (e.version !== version) versions.push([e.library_id, version]);
      }
      for (let offset = 0; offset < versions.length; offset += 32)
        db.prepare(
          `WITH updates AS (SELECT json_extract(value,'$[0]') library_id,json_extract(value,'$[1]') version FROM json_each(?))
          UPDATE corpus_entries SET version=(SELECT version FROM updates u WHERE u.library_id=corpus_entries.library_id)
          WHERE run_id=? AND library_id IN (SELECT library_id FROM updates)`,
        ).run(JSON.stringify(versions.slice(offset, offset + 32)), id);
      receipt.changed = changed;
      receipt.notify = changed > 0;
      db.prepare(
        "UPDATE corpus_runs SET state='ready',release_at=?,receipt=? WHERE id=?",
      ).run(releaseAt, JSON.stringify(receipt), id);
      store.setSetting("corpusHead", id);
      // These runs can no longer pass the base check. Do not pin their bytes
      // forever after an interrupted or competing transfer.
      db.prepare(
        "UPDATE corpus_runs SET state='superseded' WHERE state='staging' AND base IS NOT ?",
      ).run(id);
    });
    return receipt;
  }
  function publishDue(now = new Date()) {
    if (store.getSetting("corpusPublicationPaused")) return null;
    const ready = db
      .prepare<Run>(
        "SELECT * FROM corpus_runs WHERE state='ready' AND release_at<=? ORDER BY created_at DESC,rowid DESC LIMIT 1",
      )
      .get(now.toISOString());
    if (!ready) return null;
    db.transaction(() => {
      db.prepare(
        "UPDATE corpus_runs SET state='published',published_at=? WHERE state='ready' AND release_at<=?",
      ).run(now.toISOString(), now.toISOString());
      store.setSetting("corpusPublished", ready.id);
      store.setSetting("corpusPublicationDate", localDate(now));
    });
    return ready.id;
  }
  function pending() {
    if (store.getSetting("corpusPublicationPaused")) return null;
    const id = head();
    const r = id ? run(id) : null;
    return r?.state === "ready"
      ? {
          runId: r.id,
          files: (JSON.parse(r.receipt!) as CorpusReceipt).files,
          releaseAt: r.release_at!,
        }
      : null;
  }
  function connection() {
    const latest = head();
    const validated = latest ? run(latest) : null;
    const active = db
      .prepare<Run>(
        "SELECT * FROM corpus_runs WHERE state='staging' AND base IS ? ORDER BY created_at DESC,rowid DESC LIMIT 1",
      )
      .get(latest);
    return {
      lastCompletedAt: validated?.receipt
        ? (JSON.parse(validated.receipt) as CorpusReceipt).completedAt
        : null,
      active: active
        ? { runId: active.id, ...corpusProgress(db, active.id) }
        : null,
    };
  }
  function publishNow(id: string, now = new Date()) {
    requireCorpus(
      !store.getSetting("corpusPublicationPaused"),
      "CORPUS_PUBLICATION_PAUSED",
    );
    const r = run(id);
    const replayed = r.state === "published" && published() === id;
    requireCorpus(replayed || r.state === "ready", "CORPUS_NOT_READY");
    requireCorpus(replayed || head() === id, "CORPUS_HEAD_CHANGED");
    const publishedAt = replayed ? r.published_at! : now.toISOString();
    if (!replayed)
      db.transaction(() => {
        // Ready runs form the validated chain ending at head. Publish its
        // history too; leave every staging transfer and the daily clock alone.
        db.prepare(
          "UPDATE corpus_runs SET state='published',published_at=? WHERE state='ready'",
        ).run(publishedAt);
        store.setSetting("corpusPublished", id);
        store.setSetting("corpusPublicationDate", localDate(now));
      });
    return {
      runId: id,
      files: (JSON.parse(r.receipt!) as CorpusReceipt).files,
      publishedAt,
      replayed,
    };
  }
  function snapshot(id?: string) {
    const key = id || published();
    if (!key) return null;
    const r = run(key);
    requireCorpus(r.state === "published", "CORPUS_NOT_PUBLISHED");
    return key;
  }
  let cachedIndex: {
    key: string;
    files: CorpusEntry[];
    importedAt: string;
    revisions: number;
  } | null = null;
  function index(id?: string) {
    const key = snapshot(id);
    if (!key)
      return { snapshot: null, files: [], importedAt: "", revisions: 0 };
    const revisionKey =
      published() + ":" + (store.getSetting("corpusLastPrune") || "");
    const cacheKey = key + ":" + revisionKey;
    if (cachedIndex?.key === cacheKey) return { snapshot: key, ...cachedIndex };
    const files = db
      .prepare<{ metadata: string; sha256: string; version: number }>(
        "SELECT metadata,sha256,version FROM corpus_entries WHERE run_id=? ORDER BY path",
      )
      .all(key)
      .map(
        (e) =>
          ({
            ...JSON.parse(e.metadata),
            sha256: e.sha256,
            version: e.version,
          }) as CorpusEntry,
      )
      .filter((e) => visible(e.path));
    // This aggregate spans publication history. Persist it across Durable
    // Object sleeps; only a publication or retention pass can change it.
    const summary = JSON.parse(
      store.getSetting("corpusRevisionSummary") || "null",
    ) as { key: string; count: number } | null;
    const revisions =
      summary?.key === revisionKey
        ? summary.count
        : db
            .prepare<{ n: number }>(
              `SELECT count(*) n FROM (
      SELECT e.library_id,e.version FROM corpus_entries e JOIN corpus_runs r ON r.id=e.run_id
      WHERE r.state='published' ${legacy ? "AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')" : ""}
      AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=e.sha256)
      GROUP BY e.library_id,e.version)`,
            )
            .get()!.n;
    if (summary?.key !== revisionKey)
      store.setSetting(
        "corpusRevisionSummary",
        JSON.stringify({ key: revisionKey, count: revisions }),
      );
    cachedIndex = {
      key: cacheKey,
      files,
      importedAt: run(key).created_at,
      revisions,
    };
    return { snapshot: key, ...cachedIndex };
  }
  // Manifests may have stored decomposed paths, which SQL cannot compare. A
  // published run never changes: keep the paths concerned for a few of them.
  const decomposedPaths = new Map<string, Map<string, string>>();
  function decomposed(key: string) {
    const known = decomposedPaths.get(key);
    if (known) return known;
    const paths = new Map(
      db
        .prepare<{ path: string }>(
          "SELECT path FROM corpus_entries WHERE run_id=? AND path GLOB '*[^ -~]*'",
        )
        .all(key)
        .filter(({ path }) => path !== composed(path))
        .map(({ path }) => [composed(path), path]),
    );
    if (decomposedPaths.size >= 8)
      decomposedPaths.delete(decomposedPaths.keys().next().value!);
    decomposedPaths.set(key, paths);
    return paths;
  }
  /** Whether a published run has files under this folder. */
  function hasFolder(folder: string, key: string) {
    folder = composed(folder);
    return (
      Boolean(
        db
          .prepare(
            "SELECT 1 FROM corpus_entries WHERE run_id=? AND path>=? AND path<? LIMIT 1",
          )
          .get(key, folder, folder + "\uffff"),
      ) || [...decomposed(key).keys()].some((path) => path.startsWith(folder))
    );
  }
  function catalog(
    id?: string,
    prefix = "",
    q = "",
    offset = 0,
    options?: SearchOptions,
    content?: Map<string, string>,
  ) {
    const { snapshot: key, files: all } = index(id);
    if (!key) return { snapshot: null, total: 0, files: [], folders: [] };
    prefix = composed(prefix);
    const within = all.filter((e) => composed(e.path).startsWith(prefix));
    const folders = [
      ...new Set(
        within
          .map((e) => composed(e.path).slice(prefix.length))
          .filter((p) => p.includes("/"))
          .map((p) => prefix + p.split("/")[0] + "/"),
      ),
    ];
    const recursive = !!q || !!options?.format;
    const found = within.filter(
      (e) =>
        (!options?.format || fileFormat(e.path) === options.format) &&
        (q
          ? content
            ? content.has(e.path)
            : fold(e.path).includes(fold(q))
          : recursive || !composed(e.path).slice(prefix.length).includes("/")),
    );
    found.sort(
      (a, b) =>
        (options?.sort === "recent"
          ? (Date.parse(b.modifiedAt || "") || 0) -
            (Date.parse(a.modifiedAt || "") || 0)
          : options?.sort === "size"
            ? b.bytes - a.bytes
            : 0) || comparePaths(a.path, b.path),
    );
    return {
      snapshot: key,
      total: found.length,
      corpusTotal: all.length,
      files: found.slice(offset, offset + 100).map((f) => ({
        ...f,
        ...(content?.has(f.path) ? { snippet: content.get(f.path) } : {}),
      })),
      folders: recursive ? [] : folders,
      formats: [...new Set(within.map((f) => fileFormat(f.path)))].sort(),
    };
  }
  function find(path: string, id?: string) {
    if (!visible(path)) return null;
    const key = snapshot(id);
    if (!key) return null;
    const entry = db.prepare<EntryRow>(
      "SELECT * FROM corpus_entries WHERE run_id=? AND path=?",
    );
    let e = entry.get(key, path) ?? entry.get(key, composed(path));
    if (!e) {
      const stored = decomposed(key).get(composed(path));
      if (stored) e = entry.get(key, stored);
    }
    requireCorpus(
      !e ||
        !db
          .prepare("SELECT 1 FROM corpus_pruned_content WHERE sha256=?")
          .get(e.sha256),
      "CORPUS_VERSION_PRUNED",
    );
    return e
      ? ({
          ...JSON.parse(e.metadata),
          sha256: e.sha256!,
          version: e.version,
        } as CorpusEntry)
      : null;
  }
  function history(libraryId: string) {
    const rows = db
      .prepare<{ run_id: string; metadata: string; version: number }>(
        "SELECT e.run_id,e.metadata,e.version FROM corpus_entries e JOIN corpus_runs r ON r.id=e.run_id WHERE e.library_id=? AND r.state='published' AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=e.sha256) ORDER BY r.created_at DESC,r.rowid DESC",
      )
      .all(libraryId);
    const seen = new Set<number>();
    return rows
      .filter((r) => {
        if (!visible((JSON.parse(r.metadata) as CorpusFile).path)) return false;
        if (seen.has(r.version)) return false;
        seen.add(r.version);
        return true;
      })
      .map((r) => ({
        snapshot: r.run_id,
        path: (JSON.parse(r.metadata) as CorpusFile).path,
        version: r.version,
      }));
  }
  return {
    visible,
    linkRoots,
    begin,
    status,
    expected,
    received,
    commit,
    beginUploads,
    awaitingUpload,
    commitUploads,
    receivedFiles,
    publishDue,
    pending,
    connection,
    publishNow,
    catalog,
    index,
    find,
    hasFolder,
    snapshot,
    history,
  };
}
export type Corpus = ReturnType<typeof createCorpus>;
