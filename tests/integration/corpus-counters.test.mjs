import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../server/store.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import {
  initializeStorageCounters,
  corpusStorageBytes,
  initializeProgressCounters,
  corpusProgress,
} from "../../server/corpus-counters.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

test("usage counters include outstanding reservations, deduplication, failed streams and cleanup across restart", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const db = store.db;
  let blobs = createCorpusBlobs(db);
  const put = (text) =>
    blobs.put(
      blobKey(sha(text)),
      new Response(text).body,
      Buffer.byteLength(text),
    );
  await put("verified");
  await put("verified");
  assert.equal(corpusStorageBytes(db), 8);
  await assert.rejects(
    blobs.put(blobKey(sha("wrong")), new Response("bad").body, 3),
  );
  assert.equal(corpusStorageBytes(db), 8);
  db.prepare("INSERT INTO corpus_blob_uploads VALUES (?,?)").run(
    "incomplete",
    99,
  );
  assert.equal(corpusStorageBytes(db), 107);
  db.prepare("UPDATE corpus_blob_uploads SET bytes=? WHERE id=?").run(
    100,
    "incomplete",
  );
  assert.equal(corpusStorageBytes(db), 108);
  // Simulate migrating data saved by the previous version before counters existed.
  db.exec("DELETE FROM corpus_storage_usage");
  initializeStorageCounters(db);
  assert.equal(corpusStorageBytes(db), 108);
  blobs = createCorpusBlobs(db);
  assert.equal(corpusStorageBytes(db), 8);
  assert.equal(
    await new Response((await blobs.get(blobKey(sha("verified")))).body).text(),
    "verified",
  );
  assert.throws(
    () =>
      db.transaction(() => {
        db.prepare("UPDATE corpus_blobs SET bytes=bytes+1").run();
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(corpusStorageBytes(db), 8);
  db.prepare("DELETE FROM corpus_blobs").run();
  assert.equal(corpusStorageBytes(db), 0);
});

test("pre-counter staging sessions resume and commit without retransmitting already received files", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const db = store.db;
  const corpus = createCorpus(store);
  const files = Array.from({ length: 3 }, (_, i) => ({
    libraryId: "libfile_" + i,
    path: i + ".txt",
    transportId: "file_" + i,
    revision: null,
    bytes: 1,
    modifiedAt: "2026-10-24T15:00:00Z",
    mime: null,
  }));
  const m = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  const run = corpus.begin(m).run.id;
  assert.deepEqual({ ...corpus.status(run).counts }, { total: 3, received: 0 });
  corpus.received(run, files[0].libraryId, files[0], sha("a"));
  db.prepare("DELETE FROM corpus_progress WHERE run_id=?").run(run);
  initializeProgressCounters(db);
  assert.deepEqual({ ...corpusProgress(db, run) }, { total: 3, received: 1 });
  assert.equal(corpus.status(run).missing.length, 2);
  corpus.received(run, files[0].libraryId, files[0], sha("a"));
  corpus.received(run, files[1].libraryId, files[1], sha("b"));
  corpus.received(run, files[2].libraryId, files[2], sha("c"));
  assert.deepEqual({ ...corpus.status(run).counts }, { total: 3, received: 3 });
  const receipt = corpus.commit(run, m, new Date("2026-10-24T21:00:00Z"));
  assert.equal(receipt.changed, 3);
  assert.equal(corpus.commit(run, m).replayed, true);
  assert.equal(corpus.publishDue(new Date("2026-10-24T21:00:01Z")), run);
  const next = corpus.begin(m).run.id;
  assert.deepEqual(
    { ...corpus.status(next).counts },
    { total: 3, received: 3 },
  );
  assert.equal(next, run);
  assert.equal(corpus.commit(next, m).replayed, true);
  assert.equal(corpus.commit(next, m).notify, false);
  db.prepare("DELETE FROM corpus_entries WHERE run_id=? AND library_id=?").run(
    run,
    files[0].libraryId,
  );
  assert.deepEqual({ ...corpusProgress(db, run) }, { total: 2, received: 2 });
});
