import assert from "node:assert/strict";
import test from "node:test";
import { createCorpus } from "../../server/corpus.ts";
import { openStore } from "../../server/store.ts";
import { createCorpusR2PublishedVerification } from "../../worker/corpus-r2-published-verification.ts";

const published = "published";
const historical = "historical";
const digest = (index) => index.toString(16).padStart(64, "0");

function fixture(t) {
  const store = openStore();
  t.after(() => store.close());
  createCorpus(store);
  const { db } = store;
  db.exec(`CREATE TABLE corpus_r2_objects (
    key TEXT PRIMARY KEY, object_key TEXT UNIQUE NOT NULL, bytes INTEGER NOT NULL);
    CREATE INDEX corpus_r2_release_blobs
    ON corpus_entries(run_id,sha256) WHERE sha256 IS NOT NULL;`);
  const run = db.prepare(
    "INSERT INTO corpus_runs (id,manifest_hash,state,created_at) VALUES (?,?,'published','2026-01-01')",
  );
  run.run(published, published);
  run.run(historical, historical);
  store.setSetting("corpusPublished", published);
  const entry = db.prepare(
    "INSERT INTO corpus_entries (run_id,library_id,path,metadata,fingerprint,sha256) VALUES (?,?,?,?,?,?)",
  );
  const remote = db.prepare(
    "INSERT INTO corpus_r2_objects (key,object_key,bytes) VALUES (?,?,?)",
  );
  return {
    store,
    add(
      index,
      {
        runId = published,
        file = `Sources/${index}.pdf`,
        bytes = 3,
        exists = true,
      } = {},
    ) {
      const key = digest(index);
      entry.run(runId, file, file, JSON.stringify({ bytes }), file, key);
      if (exists) remote.run(`sha256/${key}`, key, bytes);
    },
  };
}

test("published R2 verification resumes, deduplicates and downloads bounded pages", async (t) => {
  const { store, add } = fixture(t);
  for (let index = 1; index <= 65; index++) add(index);
  add(1, { file: "Sources/alias.pdf", exists: false });
  add(66, { file: "root.ZIP", exists: false });
  add(67, { exists: false });
  store.db
    .prepare("INSERT INTO corpus_pruned_content VALUES (?, '2026-01-01', 3)")
    .run(digest(67));
  add(68, { runId: historical, exists: false });
  const downloads = [];
  let concurrent = 0;
  let mostConcurrent = 0;
  const blobs = {
    async get(key, range) {
      assert.deepEqual(range, { offset: 0, length: 1 });
      downloads.push(key);
      concurrent++;
      mostConcurrent = Math.max(mostConcurrent, concurrent);
      await new Promise(setImmediate);
      concurrent--;
      return { size: 1, body: new Response(new Uint8Array([3])).body };
    },
  };
  const verification = createCorpusR2PublishedVerification(store, blobs);
  assert.deepEqual(await verification.verify(published), {
    checked: 64,
    complete: false,
  });
  assert.equal(mostConcurrent, 4);
  const resumed = createCorpusR2PublishedVerification(store, blobs);
  assert.deepEqual(resumed.status(published), { checked: 64, complete: false });
  assert.deepEqual(resumed.status(historical), { checked: 0, complete: false });
  assert.deepEqual(await resumed.verify(published), {
    checked: 65,
    complete: true,
  });
  assert.deepEqual(await resumed.verify(published), {
    checked: 65,
    complete: true,
  });
  assert.equal(downloads.length, 65);
  assert.equal(new Set(downloads).size, 65);
});

test("published R2 verification rejects inconsistent copies, failed downloads and changed publications", async (t) => {
  const { store, add } = fixture(t);
  add(1);
  add(1, { file: "Sources/alias.pdf", bytes: 4, exists: false });
  let body = "";
  let switchPublication = false;
  const verification = createCorpusR2PublishedVerification(store, {
    async get() {
      if (switchPublication) store.setSetting("corpusPublished", historical);
      return { size: 1, body: new Response(body).body };
    },
  });
  await assert.rejects(
    verification.verify(published),
    /CORPUS_R2_PUBLISHED_INCOMPLETE/,
  );
  store.db
    .prepare("DELETE FROM corpus_entries WHERE path=?")
    .run("Sources/alias.pdf");
  await assert.rejects(verification.verify(published), /CORPUS_R2_READ_FAILED/);
  body = "x";
  switchPublication = true;
  await assert.rejects(
    verification.verify(published),
    /CORPUS_R2_PUBLISHED_CHANGED/,
  );
  assert.deepEqual(verification.status(published), {
    checked: 0,
    complete: false,
  });
});
