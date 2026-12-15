import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import { createCorpusRetention } from "../../server/corpus-retention.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

test("refused text/HTML previews do not pin binary originals or block retention of superseded versions", async (t) => {
  const store = openStore(),
    corpus = createCorpus(store),
    retention = createCorpusRetention(store, () => 0, {
      files: 12,
      database: 100000,
    });
  const blobs = createCorpusBlobs(store.db, 12, () => 0, retention.makeRoom);
  let first;
  for (let revision = 1; revision <= 2; revision++) {
    const files = ["pdf", "png", "zip"].map((extension, i) => ({
      libraryId: "libfile_release" + i,
      transportId: "file_release_" + i,
      path: "Sources/demo." + extension,
      bytes: 2,
      revision: String(revision),
      modifiedAt: null,
      mime: null,
    }));
    const manifest = {
      schema_version: 3,
      folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
      complete: true,
      files,
    };
    const { run } = corpus.begin(manifest);
    for (const [i, file] of files.entries()) {
      const bytes = Buffer.from([revision, i]);
      await blobs.put(blobKey(sha(bytes)), new Response(bytes).body, 2, () =>
        corpus.received(run.id, file.libraryId, file, sha(bytes)),
      );
    }
    corpus.commit(run.id, manifest);
    corpus.publishNow(run.id);
    if (revision === 1) first = run.id;
  }
  const token = "fixture-reader-release-".repeat(3);
  const server = createApp({
    store,
    token,
    corpusAccess: { corpus, blobs },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    authorization: `Bearer ${token}`,
    "sec-fetch-dest": "iframe",
    "sec-fetch-site": "same-origin",
  };
  for (const extension of ["pdf", "png", "zip"])
    for (const mode of ["text", "html"]) {
      const response = await fetch(
        base +
          "/api/corpus/file?" +
          new URLSearchParams({
            path: "Sources/demo." + extension,
            snapshot: first,
            mode,
          }),
        { headers },
      );
      assert.equal(response.status, mode === "text" ? 415 : 422);
      await response.arrayBuffer();
      assert.equal(blobs.pinned().size, 0);
    }
  retention.makeRoom(6, 6, blobs.pinned());
  assert.equal(retention.status().fileBytes, 6);
  const response = await fetch(
    base + "/api/corpus/file?path=Sources%2Fdemo.pdf&mode=download",
    { headers },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    Buffer.from([2, 0]),
  );
  assert.equal(blobs.pinned().size, 0);
});

test("a storage exception releases its own read pin without releasing another active reader", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const blobs = createCorpusBlobs(store.db),
    key = blobKey(sha("ok"));
  await blobs.put(key, new Response("ok").body, 2);
  const good = await blobs.get(key);
  const prepare = store.db.prepare.bind(store.db);
  t.mock.method(store.db, "prepare", (sql) => {
    const statement = prepare(sql);
    return sql.includes("FROM corpus_blob_chunks")
      ? {
          ...statement,
          get() {
            throw Error("fixture SQLite failure");
          },
        }
      : statement;
  });
  const broken = await blobs.get(key);
  await assert.rejects(
    new Response(broken.body).text(),
    /fixture SQLite failure/,
  );
  assert.equal(blobs.pinned().has(key), true);
  assert.equal(await new Response(good.body).text(), "ok");
  assert.equal(blobs.pinned().size, 0);
});
