import { createHash } from "node:crypto";
import { z } from "zod";
import type { Store } from "./archive.ts";
import { readZip } from "./importer.ts";
import { isCorpusRoot } from "../shared/corpus.ts";
import {
  sourceKey,
  sourceUrl,
  type LibraryScope,
} from "../scripts/library-sync/scope.ts";

export const ZIP_LIMIT = 10 * 1024 * 1024;
const digest = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export class TransferError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
const check = (condition: unknown, code: string): void => {
  if (!condition) throw new TransferError(code);
};
const metadata = z.object({
  name: z.string(),
  path: z.string(),
  library_file_id: z.string(),
  file_id: z.string(),
  version_id: z.string().regex(/^[1-9]\d{0,14}$/),
  size_bytes: z.number().int().min(0).max(ZIP_LIMIT),
  modified_at: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  mime_type: z.literal("text/markdown"),
});
const manifestSchema = z.object({
  schema_version: z.literal(2),
  folder: z.object({
    id: z.string(),
    path: z.string().refine(isCorpusRoot),
    name: z.string().min(1),
  }),
  files: z
    .array(
      z.object({
        expected_name: z.string(),
        expected_library_file_id: z.string(),
        metadata_before: metadata,
        metadata_after: metadata,
        received_library_file_id: z.string(),
        received_version: z.string(),
        archive_member: z.string(),
        size_bytes_calculated: z.number().int(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .length(4),
});
export type LibraryBundle = Awaited<ReturnType<typeof readLibraryBundle>>;
export async function readLibraryBundle(
  buffer: Buffer,
  folderId: string,
  scope: LibraryScope,
  expectedFolderPath?: string,
) {
  check(buffer.length <= ZIP_LIMIT, "ARCHIVE_TOO_LARGE");
  const paths = [
    "manifest.json",
    ...scope.map((s) => `originaux/${s.filename}`),
  ];
  let entries;
  try {
    entries = await readZip(buffer, {
      totalBytes: 20 * 1024 * 1024,
      strictPaths: paths,
    });
  } catch {
    throw new TransferError("INVALID_LIBRARY_ARCHIVE");
  }
  check(entries.length === 5, "INCOMPLETE_LIBRARY_ARCHIVE");
  const raw = Buffer.from(
    entries.find((e) => e.sourceKey === "manifest.json")?.dataBase64 || "",
    "base64",
  );
  check(raw.length <= 65536, "MANIFEST_TOO_LARGE");
  let manifest;
  try {
    manifest = manifestSchema.parse(JSON.parse(raw.toString("utf8")));
  } catch {
    throw new TransferError("INVALID_LIBRARY_MANIFEST");
  }
  const root = manifest.folder.path;
  check(
    manifest.folder.id === folderId &&
      (!expectedFolderPath || root === expectedFolderPath) &&
      (root === "/" || root.split("/").at(-1) === manifest.folder.name),
    "INVALID_LIBRARY_MANIFEST",
  );
  const files = scope.map((scope) => {
    const matches = manifest.files.filter(
      (f) => f.expected_library_file_id === scope.libraryId,
    );
    check(matches.length === 1, "LIBRARY_IDENTITY_MISMATCH");
    const file = matches[0],
      before = file.metadata_before;
    check(
      file.expected_name === scope.filename &&
        before.name === scope.filename &&
        before.library_file_id === scope.libraryId &&
        before.path === `${root === "/" ? "" : root}/${scope.filename}` &&
        file.received_library_file_id === scope.libraryId,
      "LIBRARY_IDENTITY_MISMATCH",
    );
    check(
      JSON.stringify(before) === JSON.stringify(file.metadata_after) &&
        file.received_version === before.version_id,
      "LIBRARY_VERSION_CHANGED",
    );
    check(
      file.archive_member === `originaux/${scope.filename}`,
      "LIBRARY_PATH_MISMATCH",
    );
    const content = Buffer.from(
      entries.find((e) => e.sourceKey === file.archive_member)!.dataBase64,
      "base64",
    );
    const sha256 = digest(content);
    check(
      content.length === before.size_bytes &&
        content.length === file.size_bytes_calculated &&
        sha256 === file.sha256,
      "LIBRARY_BYTES_MISMATCH",
    );
    return {
      ...scope,
      bytes: content,
      sha256,
      revision: before.version_id,
      modifiedAt: before.modified_at,
      transportFileId: before.file_id,
    };
  });
  return {
    files,
    bundleDigest: digest(
      JSON.stringify(files.map((f) => [f.libraryId, f.revision, f.sha256])),
    ),
  };
}

type Stored = {
  id: number;
  document_id: string;
  version: number;
  title: string;
  filename: string;
  category: string;
  source_url: string | null;
  publication_id: string | null;
  source_revision: string | null;
  blob: Uint8Array;
};
export function libraryTransfer(store: Store, scope: LibraryScope) {
  const db = store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS library_transfer_versions (
    library_id TEXT NOT NULL, revision TEXT NOT NULL, sha256 TEXT NOT NULL, modified_at TEXT NOT NULL,
    PRIMARY KEY(library_id,revision));
    CREATE TABLE IF NOT EXISTS library_transfer_runs (
      proposal_id TEXT PRIMARY KEY, bundle_digest TEXT NOT NULL, completed_at TEXT NOT NULL, receipt TEXT NOT NULL);`);
  function originals() {
    return scope.map((scope) => {
      const revisions = db
        .prepare<Stored>(
          `SELECT r.id,r.document_id,r.version,r.title,r.filename,r.category,r.source_url,r.publication_id,r.source_revision,r.blob FROM documents d JOIN revisions r ON r.document_id=d.id WHERE d.source_key=? ORDER BY r.version`,
        )
        .all(sourceKey(scope.libraryId));
      check(revisions.length > 0, "EXISTING_LIBRARY_DOCUMENT_REQUIRED");
      const versions = revisions.map((r) => {
        check(
          r.filename === scope.filename &&
            r.source_url === sourceUrl(scope.libraryId),
          "STORED_LIBRARY_IDENTITY_MISMATCH",
        );
        const chunks = db
          .prepare<{ position: number; data: Uint8Array }>(
            "SELECT position,data FROM revision_chunks WHERE revision_id=? ORDER BY position",
          )
          .all(r.id);
        check(
          !chunks.some((c, i) => c.position !== i),
          "STORED_CHUNKS_INVALID",
        );
        const bytes = chunks.length
          ? Buffer.concat(chunks.map((c) => Buffer.from(c.data)))
          : Buffer.from(r.blob);
        return { ...r, sha256: digest(bytes), size: bytes.length };
      });
      return { scope, versions, latest: versions.at(-1)! };
    });
  }
  function plan(bundle: LibraryBundle) {
    const current = originals();
    const files = bundle.files.map((f, i) => {
      const known = db
        .prepare<{ revision: string; sha256: string }>(
          "SELECT revision,sha256 FROM library_transfer_versions WHERE library_id=? ORDER BY CAST(revision AS INTEGER) DESC",
        )
        .all(f.libraryId);
      const same = known.find((r) => r.revision === f.revision);
      check(!same || same.sha256 === f.sha256, "SOURCE_REVISION_CONFLICT");
      check(
        !known[0] || BigInt(f.revision) >= BigInt(known[0].revision),
        "STALE_LIBRARY_REVISION",
      );
      return {
        name: f.filename,
        libraryId: f.libraryId,
        sourceRevision: f.revision,
        sha256: f.sha256,
        bytes: f.bytes.length,
        siteVersion: current[i].latest.version,
        action: current[i].versions.some((v) => v.sha256 === f.sha256)
          ? ("unchanged" as const)
          : ("update" as const),
      };
    });
    const proposalId = digest(
      JSON.stringify([
        bundle.bundleDigest,
        current.map((c) => [c.latest.version, c.latest.sha256]),
      ]),
    );
    return {
      current,
      proposalId,
      files,
      changes: files.filter((f) => f.action === "update").length,
    };
  }
  function preview(bundle: LibraryBundle) {
    const { current: _current, ...result } = plan(bundle);
    return {
      ...result,
      kind: "preview" as const,
      sourceEvidence: "work-export-manifest" as const,
    };
  }
  function apply(bundle: LibraryBundle, proposalId: string) {
    const prior = db
      .prepare<{ bundle_digest: string; receipt: string }>(
        "SELECT bundle_digest,receipt FROM library_transfer_runs WHERE proposal_id=?",
      )
      .get(proposalId);
    if (prior) {
      check(
        prior.bundle_digest === bundle.bundleDigest,
        "PROPOSAL_CONTENT_MISMATCH",
      );
      return { ...JSON.parse(prior.receipt), replayed: true, notify: false };
    }
    const result = plan(bundle);
    check(result.proposalId === proposalId, "PREVIEW_STALE_RETRY_REQUIRED");
    const now = new Date();
    const records = bundle.files.flatMap((f, i) =>
      result.files[i].action === "unchanged"
        ? []
        : [
            {
              sourceKey: sourceKey(f.libraryId),
              filename: f.filename,
              title: result.current[i].latest.title,
              category: f.category,
              status: "a_verifier",
              sourceDate: f.modifiedAt.slice(0, 10),
              sourceUrl: sourceUrl(f.libraryId),
              sourceRevision: `library/${f.libraryId}/${f.revision}`,
              origin: "ChatGPT Library · export Work",
              dataBase64: f.bytes.toString("base64"),
            },
          ],
    );
    const receipt = {
      kind: "receipt" as const,
      proposalId,
      completedAt: now.toISOString(),
      updated: result.changes,
      unchanged: 4 - result.changes,
      published: false,
      replayed: false,
      notify: result.changes > 0,
    };
    const recordReceipt = () => {
      for (const f of bundle.files)
        db.prepare(
          "INSERT OR IGNORE INTO library_transfer_versions VALUES (?,?,?,?)",
        ).run(f.libraryId, f.revision, f.sha256, f.modifiedAt);
      db.prepare("INSERT INTO library_transfer_runs VALUES (?,?,?,?)").run(
        proposalId,
        bundle.bundleDigest,
        receipt.completedAt,
        JSON.stringify(receipt),
      );
      store.setSetting("libraryLastSync", receipt.completedAt);
    };
    // The receipt and imported originals commit together, so a lost response can
    // be replayed after a process restart without producing another revision.
    if (records.length)
      store.import(records, now, { beforeCommit: recordReceipt });
    else db.transaction(recordReceipt);
    return receipt;
  }
  function status() {
    const latest = db
      .prepare<{ receipt: string }>(
        "SELECT receipt FROM library_transfer_runs ORDER BY completed_at DESC,rowid DESC LIMIT 1",
      )
      .get();
    return {
      kind: "status" as const,
      lastTransfer: latest ? JSON.parse(latest.receipt) : null,
      files: originals().map(({ scope, latest }) => ({
        name: scope.filename,
        libraryId: scope.libraryId,
        siteVersion: latest.version,
        bytes: latest.size,
        sha256: latest.sha256,
        pending: !latest.publication_id,
      })),
    };
  }
  return { preview, apply, status };
}
