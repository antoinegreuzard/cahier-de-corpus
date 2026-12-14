import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../server/store.ts";
import {
  createCorpusBlobs,
  CORPUS_CHUNK,
} from "../../server/corpus-storage.ts";
import { sha } from "../../server/corpus.ts";
import { blobKey } from "../../server/corpus-blobs.ts";

test("SQLite blobs: bounded chunks, precise ranges, deduplication, corruption and budget", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const bytes = Buffer.alloc(CORPUS_CHUNK * 2 + 13, 42),
    key = blobKey(sha(bytes));
  let storage = createCorpusBlobs(store.db, bytes.length + 10);
  const put = (data, k = key, count = data.length) =>
    storage.put(k, new Response(data).body, count);
  assert.equal(await storage.get(key), null);
  await assert.rejects(put(bytes, "bad"), /INVALID_SHA256/);
  await assert.rejects(put(bytes, key, -1), /SIZE_MISMATCH/);
  await assert.rejects(put(bytes, blobKey("0".repeat(64))), /INTEGRITY/);
  await assert.rejects(put(bytes, key, bytes.length - 1), /INTEGRITY/);
  await assert.rejects(put(bytes, key, bytes.length + 1), /INTEGRITY/);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    0,
  );
  await put(bytes);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    3,
  );
  await put(bytes);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blobs").get().n,
    1,
  );
  const all = await storage.get(key);
  assert.deepEqual(
    Buffer.from(await new Response(all.body).arrayBuffer()),
    bytes,
  );
  const slice = await storage.get(key, { offset: CORPUS_CHUNK - 2, length: 9 });
  assert.deepEqual(
    Buffer.from(await new Response(slice.body).arrayBuffer()),
    bytes.subarray(CORPUS_CHUNK - 2, CORPUS_CHUNK + 7),
  );
  await assert.rejects(
    storage.get(key, { offset: -1, length: 2 }),
    /INVALID_BLOB_RANGE/,
  );
  await assert.rejects(put(Buffer.from("different")), /SIZE_MISMATCH/);
  const empty = Buffer.alloc(0);
  await put(empty, blobKey(sha(empty)));
  assert.equal(
    (
      await new Response(
        (await storage.get(blobKey(sha(empty)))).body,
      ).arrayBuffer()
    ).byteLength,
    0,
  );
  await assert.rejects(
    put(Buffer.alloc(11), blobKey(sha(Buffer.alloc(11)))),
    /STORAGE_BUDGET/,
  );
  store.db
    .prepare("INSERT INTO corpus_blob_uploads VALUES (?,?)")
    .run("aborted", 123);
  store.db
    .prepare("INSERT INTO corpus_blob_chunks VALUES (?,?,?)")
    .run("aborted", 0, Buffer.from("partial"));
  storage = createCorpusBlobs(store.db);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_uploads").get().n,
    0,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    3,
  );
  const full = createCorpusBlobs(store.db, undefined, () => 4 * 1024 ** 3);
  await assert.rejects(
    full.put(blobKey(sha("new")), new Response("new").body, 3),
    /STORAGE_BUDGET/,
  );
  store.db.prepare("DELETE FROM corpus_blob_chunks WHERE position=?").run(1);
  const damaged = await storage.get(key);
  await assert.rejects(
    new Response(damaged.body).arrayBuffer(),
    /CHUNK_UNAVAILABLE/,
  );
});

test("two concurrent uploads share one verified object and interrupted streams leave no partial content", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const storage = createCorpusBlobs(store.db);
  const bytes = Buffer.alloc(CORPUS_CHUNK + 2, 4),
    key = blobKey(sha(bytes));
  await Promise.all([
    storage.put(key, new Response(bytes).body, bytes.length),
    storage.put(key, new Response(bytes).body, bytes.length),
  ]);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blobs").get().n,
    1,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    2,
  );
  const body = new ReadableStream({
    pull(c) {
      c.error(Error("source interrupted"));
    },
  });
  await assert.rejects(
    storage.put(blobKey(sha("unfinished")), body, 10),
    /source interrupted/,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_uploads").get().n,
    0,
  );
});
