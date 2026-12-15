import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../../server/app.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { openStore } from "../../server/store.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";

test("full files, previews, embedded assets and ZIP reads use the resolved snapshot", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const originals = {
    "Sources/archive.zip": zipEntries([
      ["member.html", Buffer.from('<img src="map.png">').toString("base64")],
      ["map.png", Buffer.from([1, 2, 3]).toString("base64")],
    ]),
    "Sources/atlas.html": Buffer.from('<img src="map.png">'),
    "Sources/file.txt": Buffer.from("source originale"),
    "Sources/map.png": Buffer.from([1, 2, 3]),
  };
  const keys = Object.fromEntries(
    Object.entries(originals).map(([path, bytes]) => [
      path,
      blobKey(sha(bytes)),
    ]),
  );
  const files = Object.entries(originals).map(([path, bytes], index) => ({
    path,
    libraryId: `libfile_snapshot${index}`,
    transportId: `file_snapshot${index}`,
    bytes: bytes.length,
    revision: null,
    modifiedAt: null,
    mime: null,
  }));
  const manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  const publish = () => {
    const { run } = corpus.begin(manifest);
    for (const file of files)
      corpus.received(run.id, file.libraryId, file, sha(originals[file.path]));
    corpus.commit(run.id, manifest);
    corpus.publishNow(run.id);
    return run.id;
  };
  const historical = publish();
  const current = publish();
  assert.notEqual(current, historical);

  const contents = new Map(
    Object.entries(originals).map(([path, bytes]) => [keys[path], bytes]),
  );
  const reads = [];
  const blobs = {
    async get(key, range, snapshot) {
      reads.push({ key, snapshot });
      const bytes = contents.get(key);
      if (!bytes) return null;
      const payload = range
        ? bytes.subarray(range.offset, range.offset + range.length)
        : bytes;
      return { size: payload.length, body: new Response(payload).body };
    },
  };
  const token = "fixture-snapshot-r2-routing-".repeat(3);
  const server = createApp({
    store,
    token,
    corpusAccess: { corpus, blobs },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/corpus/`;
  const headers = {
    authorization: `Bearer ${token}`,
    "sec-fetch-dest": "iframe",
    "sec-fetch-site": "same-origin",
  };
  const cases = [
    [
      "file",
      { path: "Sources/file.txt", mode: "download" },
      ["Sources/file.txt"],
    ],
    [
      "file",
      { path: "Sources/file.txt", mode: "preview", snapshot: historical },
      ["Sources/file.txt"],
    ],
    [
      "file",
      { path: "Sources/atlas.html", mode: "html" },
      ["Sources/atlas.html", "Sources/map.png"],
    ],
    [
      "file",
      { path: "Sources/archive.zip", member: "member.html", mode: "info" },
      ["Sources/archive.zip"],
    ],
    [
      "file",
      {
        path: "Sources/archive.zip",
        member: "member.html",
        mode: "html",
        snapshot: historical,
      },
      ["Sources/archive.zip"],
    ],
    ["locate", { path: "Sources/member.html" }, ["Sources/archive.zip"]],
  ];
  for (const [route, query, paths] of cases) {
    reads.length = 0;
    const response = await fetch(
      base + route + "?" + new URLSearchParams(query),
      {
        headers,
      },
    );
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    assert.deepEqual(
      [...new Set(reads.map(({ key }) => key))],
      paths.map((path) => keys[path]),
    );
    assert.deepEqual(
      [...new Set(reads.map(({ snapshot }) => snapshot))],
      [query.snapshot ?? current],
    );
  }
});
