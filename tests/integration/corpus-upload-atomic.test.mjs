import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../server/store.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import { createCorpusRetention } from "../../server/corpus-retention.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { receiveCorpusFile } from "../../worker/corpus-transfer.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

function fixture(t) {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const retention = createCorpusRetention(store, () => 0, {
    files: 12,
    database: 100000,
  });
  const blobs = createCorpusBlobs(store.db, 12, () => 0, retention.makeRoom);
  const metadata = {
    libraryId: "libfile_atomic01",
    transportId: "file_atomic_01",
    path: "Sources/proof.bin",
    bytes: 2,
    revision: "1",
    modifiedAt: null,
    mime: null,
  };
  const manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files: [metadata],
  };
  const { run } = corpus.begin(manifest);
  return { store, corpus, retention, blobs, metadata, manifest, run };
}

test("rejected and invalidated corpus transfers cannot promote orphan bytes or exhaust the quota", async (t) => {
  const f = fixture(t);
  let bytes;
  t.mock.method(globalThis, "fetch", async () => new Response(bytes));
  const transfer = () =>
    receiveCorpusFile(
      f.corpus,
      f.blobs,
      f.run.id,
      f.metadata.libraryId,
      "https://fixture.invalid/file",
      f.metadata,
      sha(bytes),
    );
  bytes = Buffer.from([0, 42]);
  await transfer();
  for (let i = 1; i <= 5; i++) {
    bytes = Buffer.from([i, 42]);
    await assert.rejects(transfer(), /SOURCE_CONTENT_CONFLICT/);
  }
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blobs").get().n,
    1,
  );
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blob_uploads").get().n,
    0,
  );
  assert.equal(f.blobs.pinned().size, 0);
  f.retention.makeRoom(10);
  let finish;
  const body = new ReadableStream({
    start(c) {
      finish = () => {
        c.enqueue(new Uint8Array([7, 42]));
        c.close();
      };
    },
  });
  const pending = f.blobs.put(blobKey(sha(Buffer.from([7, 42]))), body, 2, () =>
    f.corpus.received(
      f.run.id,
      f.metadata.libraryId,
      f.metadata,
      sha(Buffer.from([7, 42])),
    ),
  );
  f.corpus.commit(f.run.id, f.manifest);
  finish();
  await assert.rejects(pending, /CORPUS_RUN_CLOSED/);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blobs").get().n,
    1,
  );
  assert.equal(f.blobs.pinned().size, 0);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blob_uploads").get().n,
    0,
  );
});

test("staged blobs deduplicate atomically and preserve verified bytes when attachment rolls back", async (t) => {
  const f = fixture(t);
  const bytes = Buffer.from("ok"),
    key = blobKey(sha(bytes));
  const first = await f.blobs.stage(key, new Response(bytes).body, 2);
  const second = await f.blobs.stage(key, new Response(bytes).body, 2);
  assert.equal(await f.blobs.get(key), null);
  assert.equal(f.blobs.pinned().has(key), true);
  assert.throws(
    () =>
      f.store.db.transaction(() => {
        first.commit();
        throw Error("rollback attachment");
      }),
    /rollback/,
  );
  assert.equal(await f.blobs.get(key), null);
  f.store.db.transaction(() => {
    first.commit();
    second.commit();
    f.corpus.received(f.run.id, f.metadata.libraryId, f.metadata, sha(bytes));
  });
  first.dispose();
  first.dispose();
  second.dispose();
  assert.throws(() => first.commit(), /UPLOAD_CLOSED/);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blobs").get().n,
    1,
  );
  await assert.rejects(
    f.blobs.put(key, new Response(bytes).body, 2, () => {
      throw Error("rejected existing attachment");
    }),
    /rejected existing/,
  );
  const saved = await f.blobs.get(key);
  assert.equal(await new Response(saved.body).text(), "ok");
  assert.equal(f.blobs.pinned().size, 0);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM corpus_blob_uploads").get().n,
    0,
  );
});

test("retention can collect old unreferenced blobs under pressure while preserving pins and referenced originals", async (t) => {
  const f = fixture(t),
    good = Buffer.from("ok"),
    orphan = Buffer.from("xx");
  await f.blobs.put(blobKey(sha(good)), new Response(good).body, 2, () =>
    f.corpus.received(f.run.id, f.metadata.libraryId, f.metadata, sha(good)),
  );
  await f.blobs.put(blobKey(sha(orphan)), new Response(orphan).body, 2);
  const release = f.blobs.hold([blobKey(sha(orphan))]);
  assert.throws(
    () => f.retention.makeRoom(10, 10, f.blobs.pinned()),
    /STORAGE_BUDGET/,
  );
  release();
  f.retention.makeRoom(10, 10, f.blobs.pinned());
  assert.equal(await f.blobs.get(blobKey(sha(orphan))), null);
  assert.equal(
    f.store.db
      .prepare("SELECT count(*) n FROM corpus_entries WHERE sha256 IS NOT NULL")
      .get().n,
    1,
  );
  const saved = await f.blobs.get(blobKey(sha(good)));
  assert.equal(await new Response(saved.body).text(), "ok");
});
