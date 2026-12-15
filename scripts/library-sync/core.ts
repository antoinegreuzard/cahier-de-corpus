import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { validateRecord } from "../../server/archive.ts";
import { localParts } from "../../server/schedule.ts";
import { isCorpusRoot } from "../../shared/corpus.ts";
import { sourceKey, sourceUrl, SyncError, type LibraryScope } from "./scope.ts";

export type ImportRecord = {
  sourceKey: string;
  filename: string;
  title: string;
  category: string;
  status: string;
  sourceUrl: string;
  origin: string;
  dataBase64: string;
  sourceDate?: string | null;
  sourceRevision?: string | null;
};
export type StoredRevision = Omit<ImportRecord, "dataBase64"> & {
  documentId: string;
  version: number;
  fileSha256: string;
  applicationHash: string;
  bytes: number;
  publicationId: string | null;
};
export type BackendState = {
  identities: {
    sourceKey: string;
    filename: string;
    sourceUrl: string | null;
  }[];
  revisions: StoredRevision[];
};
export interface Backend {
  inspect(): Promise<BackendState>;
  import(
    record: ImportRecord,
  ): Promise<{ added: number; updated: number; unchanged: number }>;
}

export type Original = {
  libraryId: string;
  filename: string;
  path: string;
  bytes: Uint8Array;
  size: number;
  // Null means the provider does not expose the value. Never infer from names.
  revision: string | null;
  sourceDate: string | null;
};
export type LibrarySnapshot = {
  folderUrl: string;
  provider: "chatgpt-library";
  evidence: string;
  originals: Original[];
};
export interface LibrarySource {
  // The adapter must verify membership and download original bytes, with a
  // coherent metadata/content snapshot. Text extraction is not this interface.
  readCurrent(): Promise<LibrarySnapshot>;
}
type Operation = {
  at: string;
  sourceKey: string;
  fileSha256: string;
  applicationHash: string;
  action: "planned" | "unchanged" | "imported" | "reconciled";
  version: number | null;
  sourceRevision: string | null;
};
type Intent = {
  sourceKey: string;
  fileSha256: string;
  applicationHash: string;
  previousVersion: number;
  sourceRevision: string | null;
};
type Ledger = {
  schemaVersion: 1;
  folderUrl: string;
  operations: Operation[];
  runs: { at: string; outcome: string }[];
  pending: Intent | null;
};
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export { sha256 };

function persist(path: string, ledger: Ledger) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(ledger, null, 2) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

export function validateState(state: BackendState, scope: LibraryScope) {
  for (const item of scope) {
    const key = sourceKey(item.libraryId),
      url = sourceUrl(item.libraryId);
    const aliases = state.identities.filter(
      (d) =>
        d.sourceKey === key ||
        d.filename === item.filename ||
        d.sourceUrl === url,
    );
    if (
      !aliases.length ||
      aliases.some(
        (d) =>
          d.sourceKey !== key ||
          d.filename !== item.filename ||
          d.sourceUrl !== url,
      )
    )
      throw new SyncError("DATABASE_IDENTITY_MISMATCH");
    const revisions = state.revisions
      .filter((r) => r.sourceKey === key)
      .sort((a, b) => a.version - b.version);
    if (
      !revisions.length ||
      revisions.some(
        (r, i) =>
          r.version !== i + 1 ||
          r.documentId !== sha256(Buffer.from(key)).slice(0, 24) ||
          r.filename !== item.filename ||
          r.sourceUrl !== url ||
          r.category !== item.category ||
          r.status !== "a_verifier" ||
          !/^[a-f0-9]{64}$/.test(r.fileSha256) ||
          !/^[a-f0-9]{64}$/.test(r.applicationHash),
      )
    )
      throw new SyncError("DATABASE_HISTORY_MISMATCH");
  }
}

function validateSnapshot(
  snapshot: LibrarySnapshot,
  folderUrl: string,
  scope: LibraryScope,
  expectedFolderPath?: string,
) {
  if (
    snapshot.provider !== "chatgpt-library" ||
    snapshot.folderUrl !== folderUrl ||
    !snapshot.evidence?.trim() ||
    !Array.isArray(snapshot.originals) ||
    snapshot.originals.length !== scope.length
  )
    throw new SyncError("LIBRARY_SCOPE_NOT_VERIFIED");
  let folderPath = expectedFolderPath;
  for (const item of scope) {
    const matches = snapshot.originals.filter(
      (d) => d.libraryId === item.libraryId,
    );
    const d = matches[0];
    const suffix = `/${item.filename}`;
    if (
      matches.length !== 1 ||
      d.filename !== item.filename ||
      !d.path.endsWith(suffix)
    )
      throw new SyncError("LIBRARY_IDENTITY_MISMATCH");
    const root = d.path.slice(0, -suffix.length) || "/";
    folderPath ??= root;
    if (!isCorpusRoot(root) || root !== folderPath)
      throw new SyncError("LIBRARY_IDENTITY_MISMATCH");
    if (!(d.bytes instanceof Uint8Array) || d.bytes.length !== d.size)
      throw new SyncError("ORIGINAL_BYTES_UNAVAILABLE");
    if (
      d.revision !== null &&
      (typeof d.revision !== "string" ||
        !d.revision.trim() ||
        d.revision.trim() !== d.revision ||
        d.revision.length > 200)
    )
      throw new SyncError("INVALID_SOURCE_REVISION");
    if (d.sourceDate !== null && typeof d.sourceDate !== "string")
      throw new SyncError("INVALID_SOURCE_DATE");
  }
}

function latest(state: BackendState, key: string) {
  return state.revisions
    .filter((r) => r.sourceKey === key)
    .sort((a, b) => b.version - a.version)[0];
}
function exactIntent(state: BackendState, intent: Intent) {
  return state.revisions.find(
    (r) =>
      r.sourceKey === intent.sourceKey &&
      r.fileSha256 === intent.fileSha256 &&
      r.applicationHash === intent.applicationHash,
  );
}

export async function synchronize({
  source,
  backend,
  folderUrl,
  folderPath,
  scope,
  registryPath,
  apply = false,
  now = () => new Date(),
}: {
  source: LibrarySource;
  backend: Backend;
  folderUrl: string;
  folderPath?: string;
  scope: LibraryScope;
  registryPath: string;
  apply?: boolean;
  now?: () => Date;
}) {
  const path = resolve(registryPath),
    lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new SyncError("SYNC_LOCKED_INTERVENTION_REQUIRED");
  }
  let ledger: Ledger | undefined;
  const operations: Operation[] = [];
  const record = (
    intent: Intent,
    action: Operation["action"],
    version: number | null,
  ) => {
    const op: Operation = {
      at: now().toISOString(),
      sourceKey: intent.sourceKey,
      fileSha256: intent.fileSha256,
      applicationHash: intent.applicationHash,
      sourceRevision: intent.sourceRevision,
      action,
      version,
    };
    ledger!.operations.push(op);
    operations.push(op);
    persist(path, ledger!);
  };
  try {
    ledger = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as Ledger)
      : {
          schemaVersion: 1,
          folderUrl,
          operations: [],
          runs: [],
          pending: null,
        };
    if (
      ledger.schemaVersion !== 1 ||
      ledger.folderUrl !== folderUrl ||
      !Array.isArray(ledger.operations) ||
      !Array.isArray(ledger.runs)
    )
      throw new SyncError("INVALID_REGISTRY");
    if (
      ledger.pending !== null &&
      (!ledger.pending ||
        !scope.some(
          (s) => sourceKey(s.libraryId) === ledger!.pending!.sourceKey,
        ) ||
        !/^[a-f0-9]{64}$/.test(ledger.pending.fileSha256) ||
        !/^[a-f0-9]{64}$/.test(ledger.pending.applicationHash) ||
        !Number.isSafeInteger(ledger.pending.previousVersion) ||
        ledger.pending.previousVersion < 1)
    )
      throw new SyncError("INVALID_REGISTRY");
    // Reconcile an interrupted request before consulting or importing a new source.
    let state = await backend.inspect();
    validateState(state, scope);
    if (ledger.pending) {
      const recovered = exactIntent(state, ledger.pending);
      if (recovered) record(ledger.pending, "reconciled", recovered.version);
      else if (
        latest(state, ledger.pending.sourceKey)?.version !==
        ledger.pending.previousVersion
      )
        throw new SyncError("AMBIGUOUS_IMPORT_INTERVENTION_REQUIRED");
      ledger.pending = null;
      persist(path, ledger);
    }
    let snapshot: LibrarySnapshot;
    try {
      snapshot = await source.readCurrent();
    } catch {
      throw new SyncError("LIBRARY_ORIGINALS_UNAVAILABLE");
    }
    validateSnapshot(snapshot, folderUrl, scope, folderPath);
    // Validate the entire snapshot before sending its first write.
    const candidates = scope.map((item) => {
      const key = sourceKey(item.libraryId),
        original = snapshot.originals.find(
          (d) => d.libraryId === item.libraryId,
        )!;
      const current = latest(state, key);
      const record: ImportRecord = {
        sourceKey: key,
        filename: item.filename,
        title: current.title,
        category: item.category,
        status: "a_verifier",
        sourceUrl: sourceUrl(item.libraryId),
        origin: current.origin,
        sourceDate: original.sourceDate,
        sourceRevision: original.revision,
        dataBase64: Buffer.from(original.bytes).toString("base64"),
      };
      let validated;
      try {
        validated = validateRecord(record);
      } catch {
        throw new SyncError("INVALID_ORIGINAL");
      }
      return {
        record,
        fileSha256: sha256(validated.blob),
        applicationHash: validated.hash,
      };
    });
    for (const candidate of candidates) {
      const known =
        candidate.record.sourceRevision &&
        state.revisions.find(
          (r) =>
            r.sourceKey === candidate.record.sourceKey &&
            r.sourceRevision === candidate.record.sourceRevision,
        );
      if (known && known.fileSha256 !== candidate.fileSha256)
        throw new SyncError("SOURCE_REVISION_CONTENT_CONFLICT");
    }
    for (const candidate of candidates) {
      // Another writer may have acted while originals were downloading.
      state = await backend.inspect();
      validateState(state, scope);
      const { record: input, fileSha256, applicationHash } = candidate;
      const previous = latest(state, input.sourceKey);
      if (previous.title !== input.title || previous.origin !== input.origin)
        throw new SyncError("DATABASE_CHANGED_DURING_RUN");
      const intent: Intent = {
        sourceKey: input.sourceKey,
        fileSha256,
        applicationHash,
        previousVersion: previous.version,
        sourceRevision: input.sourceRevision ?? null,
      };
      const knownRevision =
        input.sourceRevision &&
        state.revisions.find(
          (r) =>
            r.sourceKey === input.sourceKey &&
            r.sourceRevision === input.sourceRevision,
        );
      if (knownRevision && knownRevision.fileSha256 !== fileSha256)
        throw new SyncError("SOURCE_REVISION_CONTENT_CONFLICT");
      const knownContent = state.revisions.find(
        (r) => r.sourceKey === input.sourceKey && r.fileSha256 === fileSha256,
      );
      if (knownContent) {
        record(intent, "unchanged", knownContent.version);
        continue;
      }
      if (!apply) {
        record(intent, "planned", null);
        continue;
      }
      ledger.pending = intent;
      persist(path, ledger);
      let response: Awaited<ReturnType<Backend["import"]>> | undefined;
      let writeError: SyncError | undefined;
      try {
        response = await backend.import(input);
      } catch (error) {
        writeError = error instanceof SyncError ? error : undefined;
        /* Read back before any retry. */
      }
      state = await backend.inspect();
      validateState(state, scope);
      const saved = exactIntent(state, intent);
      if (!saved)
        throw new SyncError(
          writeError?.code.startsWith("BACKEND_HTTP_")
            ? `IMPORT_${writeError.code}_READBACK_MISSING`
            : "AMBIGUOUS_IMPORT_INTERVENTION_REQUIRED",
        );
      if (
        response &&
        (response.added !== 0 || response.updated + response.unchanged !== 1)
      )
        throw new SyncError("UNEXPECTED_IMPORT_RESULT");
      record(
        intent,
        response
          ? response.unchanged
            ? "unchanged"
            : "imported"
          : "reconciled",
        saved.version,
      );
      ledger.pending = null;
      persist(path, ledger);
    }
    ledger.runs.push({
      at: now().toISOString(),
      outcome: apply ? "verified" : "dry_run",
    });
    persist(path, ledger);
    return {
      operations,
      notify: operations.some(
        (o) => o.action === "imported" || o.action === "reconciled",
      ),
    };
  } catch (error) {
    const safe =
      error instanceof SyncError
        ? error
        : new SyncError("SYNC_FAILED_INTERVENTION_REQUIRED");
    if (ledger?.runs && Array.isArray(ledger.runs)) {
      ledger.runs.push({ at: now().toISOString(), outcome: safe.code });
      persist(path, ledger);
    }
    throw safe;
  } finally {
    // Never expire or steal a lock: a crashed process needs manual reconciliation.
    rmdirSync(lock);
  }
}

export function nextSyncAt(now: Date) {
  const p = localParts(now);
  const day = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`);
  if (Number(p.hour) * 60 + Number(p.minute) >= 19 * 60 + 30)
    day.setUTCDate(day.getUTCDate() + 1);
  const candidate = new Date(`${day.toISOString().slice(0, 10)}T19:30:00Z`);
  const offset = Number(localParts(candidate).hour) - 19;
  return new Date(candidate.getTime() - offset * 3600000).toISOString();
}
