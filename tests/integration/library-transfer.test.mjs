import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "../../server/store.ts";
import {
  readLibraryBundle as readBundle,
  libraryTransfer as createTransfer,
  ZIP_LIMIT,
} from "../../server/library-transfer.ts";
import { downloadWorkFile } from "../../server/work-file.ts";
import { fixture, zipEntries, SCOPE } from "../helpers/library-bundle.mjs";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

const readLibraryBundle = (buffer) =>
  readBundle(buffer, DEMO_CORPUS_FOLDER_ID, SCOPE);
const libraryTransfer = (store) => createTransfer(store, SCOPE);

function setup(t) {
  const s = openStore();
  t.after(() => s.close());
  s.import(fixture("1").records);
  s.publish();
  return { s, transfer: libraryTransfer(s) };
}
test("Work bundle: exact original bytes and all four source identities are checked", async () => {
  const f = fixture();
  const bundle = await readLibraryBundle(f.zip());
  assert.equal(bundle.files.length, 4);
  for (let i = 0; i < 4; i++)
    assert.deepEqual(bundle.files[i].bytes, f.bytes[i]);
  await assert.rejects(
    readLibraryBundle(Buffer.alloc(ZIP_LIMIT + 1)),
    /ARCHIVE_TOO_LARGE/,
  );
  await assert.rejects(
    readLibraryBundle(Buffer.from("broken")),
    /INVALID_LIBRARY_ARCHIVE/,
  );
  await assert.rejects(
    readLibraryBundle(zipEntries(f.entries)),
    /INCOMPLETE_LIBRARY_ARCHIVE/,
  );
  await assert.rejects(
    readLibraryBundle(
      zipEntries([
        ["manifest.json", Buffer.alloc(65537, 32).toString("base64")],
        ...f.entries,
      ]),
    ),
    /MANIFEST_TOO_LARGE/,
  );
  for (const mutate of [
    (f) => f.entries.push(["extra.md", "YQ=="]),
    (f) => f.entries.push(f.entries[0]),
    (f) => {
      f.manifest.schema_version = 1;
    },
    (f) => {
      f.manifest.files[0].expected_library_file_id = "other";
    },
    (f) => {
      f.manifest.files[0].metadata_before.name = "other.md";
    },
    (f) => {
      f.manifest.files[0].metadata_after.version_id = "3";
    },
    (f) => {
      f.manifest.files[0].archive_member = "wrong.md";
    },
    (f) => {
      f.entries[0][1] = "YWx0ZXJlZA==";
    },
    (f) => {
      f.manifest.files[0].sha256 = "0".repeat(64);
    },
    (f) => {
      f.manifest.files[0].metadata_before.modified_at = "yesterday";
    },
  ]) {
    const invalid = fixture();
    mutate(invalid);
    await assert.rejects(readLibraryBundle(invalid.zip()));
  }
});

test("Work bundle accepts the installed folder path and checks every identity within it", async () => {
  const f = fixture();
  const root = "/Collections/Fonds d’essai";
  f.manifest.folder.path = root;
  f.manifest.folder.name = "Fonds d’essai";
  for (const file of f.manifest.files) {
    file.metadata_before.path = `${root}/${file.expected_name}`;
    file.metadata_after.path = file.metadata_before.path;
  }
  const bundle = await readBundle(f.zip(), DEMO_CORPUS_FOLDER_ID, SCOPE, root);
  assert.equal(bundle.files.length, SCOPE.length);
  await assert.rejects(
    readBundle(f.zip(), DEMO_CORPUS_FOLDER_ID, SCOPE, "/Autre"),
    /INVALID_LIBRARY_MANIFEST/,
  );
  f.manifest.files[0].metadata_before.path = `/Autre/${f.manifest.files[0].expected_name}`;
  await assert.rejects(
    readBundle(f.zip(), DEMO_CORPUS_FOLDER_ID, SCOPE, root),
    /LIBRARY_IDENTITY_MISMATCH/,
  );
});
test("Work transfer: preview is read-only; import and durable receipt are atomic and idempotent", async (t) => {
  const { s, transfer } = setup(t);
  const bundle = await readLibraryBundle(fixture().zip());
  const initial = transfer.status();
  assert.equal(initial.lastTransfer, null);
  const preview = transfer.preview(bundle);
  assert.equal(preview.changes, 3);
  assert.equal(s.pendingCount(), 0);
  assert.throws(() => transfer.apply(bundle, "wrong"), /PREVIEW_STALE/);
  const receipt = transfer.apply(bundle, preview.proposalId);
  assert.equal(receipt.updated, 3);
  assert.equal(receipt.unchanged, 1);
  assert.equal(receipt.published, false);
  assert.equal(s.publications().length, 1);
  assert.equal(s.pendingCount(), 3);
  assert.equal(transfer.apply(bundle, preview.proposalId).replayed, true);
  assert.equal(transfer.apply(bundle, preview.proposalId).notify, false);
  assert.throws(
    () =>
      transfer.apply(
        { ...bundle, bundleDigest: "different" },
        preview.proposalId,
      ),
    /PROPOSAL_CONTENT_MISMATCH/,
  );
  const again = transfer.preview(bundle);
  assert.equal(again.changes, 0);
  assert.equal(transfer.apply(bundle, again.proposalId).notify, false);
  assert.equal(s.pendingCount(), 3);
  assert.equal(transfer.status().lastTransfer.updated, 0);
  assert.equal(transfer.status().files.filter((f) => f.pending).length, 3);
  const conflict = await readLibraryBundle(
    fixture("2", () => Buffer.from("conflict")).zip(),
  );
  assert.throws(() => transfer.preview(conflict), /SOURCE_REVISION_CONFLICT/);
  assert.throws(
    () =>
      transfer.preview({
        ...bundle,
        files: bundle.files.map((f) => ({ ...f, revision: "1" })),
      }),
    /STALE_LIBRARY_REVISION/,
  );
  const oldBytes = await readLibraryBundle(
    fixture("3", (i) => fixture("1").bytes[i]).zip(),
  );
  assert.equal(
    transfer.preview(oldBytes).changes,
    0,
    "known historical bytes do not create duplicate revisions",
  );
});
test("Work transfer: changed site invalidates preview; missing identities and corrupt stored chunks fail closed", async (t) => {
  const { s, transfer } = setup(t);
  const bundle = await readLibraryBundle(fixture().zip());
  const preview = transfer.preview(bundle);
  s.import(fixture("3").records);
  assert.throws(
    () => transfer.apply(bundle, preview.proposalId),
    /PREVIEW_STALE/,
  );
  s.db.exec("UPDATE revision_chunks SET position=position+10");
  assert.throws(() => transfer.status(), /STORED_CHUNKS_INVALID/);
  s.db.exec(
    "UPDATE revision_chunks SET position=position-10; UPDATE revisions SET source_url='wrong'",
  );
  assert.throws(() => transfer.status(), /STORED_LIBRARY_IDENTITY_MISMATCH/);
  const empty = openStore();
  t.after(() => empty.close());
  assert.throws(
    () => libraryTransfer(empty).preview(bundle),
    /EXISTING_LIBRARY_DOCUMENT_REQUIRED/,
  );
});
test("Work transfer: restart retains receipts and a registry failure rolls the whole import back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cahier-transfer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let s = openStore(join(dir, "state.sqlite"));
  s.import(fixture("1").records);
  s.publish();
  let transfer = libraryTransfer(s);
  const bundle = await readLibraryBundle(fixture().zip());
  const { proposalId } = transfer.preview(bundle);
  s.db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON library_transfer_runs BEGIN SELECT RAISE(ABORT, 'failed receipt'); END",
  );
  assert.throws(() => transfer.apply(bundle, proposalId), /failed receipt/);
  assert.equal(s.pendingCount(), 0);
  assert.equal(
    s.db.prepare("SELECT COUNT(*) AS n FROM library_transfer_versions").get().n,
    0,
  );
  s.db.exec("DROP TRIGGER fail_receipt");
  transfer.apply(bundle, proposalId);
  s.close();
  s = openStore(join(dir, "state.sqlite"));
  t.after(() => s.close());
  transfer = libraryTransfer(s);
  assert.equal(transfer.apply(bundle, proposalId).replayed, true);
  assert.equal(s.pendingCount(), 3);
});
test("Work file download: bounded streaming, no redirects or credentials, and safe errors", async () => {
  const url = "https://files.example.test/original.zip?signature=secret";
  assert.equal(
    (
      await downloadWorkFile(url, async (_url, options) => {
        assert.equal(options.redirect, "manual");
        assert.equal(options.headers, undefined);
        return new Response("original");
      })
    ).toString(),
    "original",
  );
  for (const bad of [
    "garbage",
    "http://files.example.test/a",
    "https://user:secret@files.example.test/a",
    "https://files.example.test:8443/a",
    "https://files.example.test/a#b",
    "https://localhost/a",
    "https://a.localhost/a",
    "https://127.0.0.1/a",
    "https://[::1]/a",
  ])
    await assert.rejects(
      downloadWorkFile(bad, () => {
        throw new Error("must not fetch");
      }),
      /INVALID_FILE_URL/,
    );
  for (const response of [
    new Response(null, {
      status: 302,
      headers: { location: "http://localhost" },
    }),
    new Response(null),
    new Response("x", { headers: { "content-length": String(ZIP_LIMIT + 1) } }),
    new Response(Buffer.alloc(ZIP_LIMIT + 1)),
  ])
    await assert.rejects(
      downloadWorkFile(url, async () => response),
      /FILE_DOWNLOAD_FAILED|ARCHIVE_TOO_LARGE/,
    );
  await assert.rejects(
    downloadWorkFile(url, async () => {
      throw new Error(url);
    }),
    (e) => e.message === "FILE_DOWNLOAD_FAILED",
  );
});
