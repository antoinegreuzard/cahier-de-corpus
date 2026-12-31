import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import {
  createCorpus,
  parseCorpusManifest,
  sha,
  safeCorpusPath,
} from "../../server/corpus.ts";
import { createApp } from "../../server/app.ts";
import {
  DEMO_CORPUS_FOLDER_ID,
  resolveCorpusLink,
} from "../../shared/corpus.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { readCorpusPack } from "../../server/corpus-pack.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";
import { renderCorpusHtml, boundedBody } from "../../server/corpus-reader.ts";
import { denseHtml } from "../helpers/dense-html.mjs";

const meta = (id, path, bytes, extra = {}) => ({
  libraryId: "libfile_" + id,
  path,
  transportId: "file_" + id,
  revision: null,
  bytes,
  modifiedAt: "2026-10-24T15:00:00Z",
  mime: null,
  ...extra,
});
const manifest = (files) => ({
  schema_version: 3,
  folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
  complete: true,
  files,
});
function setup(t) {
  const store = openStore();
  t.after(() => store.close());
  return { store, corpus: createCorpus(store) };
}
test("uploads merge into the received corpus without blocking later Library versions", (t) => {
  const { store } = setup(t);
  const corpus = createCorpus(store, DEMO_CORPUS_FOLDER_ID);
  const upload = (path, content) => ({
    path,
    bytes: content.length,
    sha256: sha(content),
  });
  assert.throws(
    () => createCorpus(store).beginUploads({ files: [upload("a.txt", "a")] }),
    /CORPUS_FOLDER_NOT_CONFIGURED/,
  );
  const m = manifest([
    meta("a", "é.txt", 1, { mime: "text/plain" }),
    meta("b", "b.txt", 1, { modifiedAt: null }),
  ]);
  const first = corpus.begin(m).run.id;
  corpus.received(first, "libfile_a", m.files[0], sha("a"));
  corpus.received(first, "libfile_b", m.files[1], sha("b"));
  corpus.commit(first, m);
  for (const [files, code] of [
    [[], /INVALID_CORPUS_UPLOAD/],
    [[upload("export.zip", "z")], /INVALID_CORPUS_UPLOAD/],
    [
      [upload("x.txt", "1"), upload("x.txt", "2")],
      /DUPLICATE_CORPUS_ID_OR_PATH/,
    ],
  ])
    assert.throws(() => corpus.beginUploads({ files }), code);
  // Identical content is recognized even when the source had no date.
  assert.equal(
    corpus.beginUploads({ files: [upload("b.txt", "b")] }).runId,
    first,
  );
  const lot = [upload("e\u0301.txt", "aa"), upload("new.txt", "n")];
  const { runId, missing } = corpus.beginUploads({ files: lot });
  assert.equal(corpus.beginUploads({ files: lot }).runId, runId);
  assert.deepEqual(missing.map((f) => f.path).sort(), ["new.txt", "é.txt"]);
  for (const { libraryId } of missing) {
    const { file, sha256 } = corpus.awaitingUpload(runId, libraryId);
    assert.equal(file.modifiedAt, null);
    corpus.received(runId, libraryId, file, sha256);
  }
  assert.throws(
    () => corpus.awaitingUpload(runId, "libfile_b"),
    /CORPUS_FILE_NOT_IN_MANIFEST/,
  );
  const receipt = corpus.commitUploads(runId);
  assert.equal(receipt.files, 3);
  assert.equal(receipt.changed, 2);
  // The Library keeps its identity for the file; its inventory stays complete
  // and therefore removes a file that only ever came from an upload.
  const next = corpus.begin(m).run.id;
  assert.throws(() => corpus.commitUploads(next), /CORPUS_UPLOAD_RUN_REQUIRED/);
  corpus.received(next, "libfile_b", m.files[1], sha("b"));
  assert.equal(corpus.commit(next, m).files, 2);
});
test("uploads alone can create, replace and prune a corpus with confirmed removals", (t) => {
  const { store } = setup(t);
  const corpus = createCorpus(store, DEMO_CORPUS_FOLDER_ID);
  const files = (contents) =>
    Object.entries(contents).map(([path, content]) => ({
      path,
      bytes: content.length,
      sha256: sha(content),
    }));
  const receive = (lot) => {
    const started = corpus.beginUploads(lot);
    for (const { libraryId } of started.missing) {
      const { file, sha256 } = corpus.awaitingUpload(started.runId, libraryId);
      corpus.received(started.runId, libraryId, file, sha256);
    }
    return started;
  };
  assert.deepEqual(corpus.receivedFiles(), { total: 0, files: [] });
  const first = receive({
    files: files({ "a.txt": "a", "b.txt": "b", "c.txt": "c" }),
    complete: true,
  });
  assert.equal(first.removedCount, 0);
  assert.equal(corpus.commitUploads(first.runId).files, 3);
  assert.deepEqual(
    corpus.receivedFiles(1).files.map((f) => f.path),
    ["b.txt", "c.txt"],
  );
  for (const lot of [
    { files: [], remove: ["absent.txt"] },
    { files: files({ "a.txt": "z" }), remove: ["a.txt"] },
  ])
    assert.throws(() => corpus.beginUploads(lot), /CORPUS_REMOVAL_NOT_FOUND/);
  assert.throws(
    () =>
      corpus.beginUploads({
        files: files({ "a.txt": "a" }),
        remove: ["b.txt"],
        complete: true,
      }),
    /INVALID_CORPUS_UPLOAD/,
  );
  const second = receive({ files: [], remove: ["b.txt"] });
  assert.deepEqual(second.removed, ["b.txt"]);
  assert.throws(
    () => corpus.commitUploads(second.runId),
    /CORPUS_REMOVALS_NOT_CONFIRMED/,
  );
  assert.equal(corpus.commitUploads(second.runId, 1).files, 2);
  const third = receive({
    files: files({ "a.txt": "a", "d.txt": "d" }),
    complete: true,
  });
  assert.deepEqual(third.removed, ["c.txt"]);
  assert.equal(third.missing.length, 1);
  assert.equal(corpus.commitUploads(third.runId, 1).changed, 2);
  // A file removed earlier comes back with its identity and version history.
  const fourth = receive({ files: files({ "b.txt": "b2" }) });
  assert.equal(corpus.commitUploads(fourth.runId).files, 3);
  assert.equal(
    store.db
      .prepare(
        "SELECT version FROM corpus_entries WHERE run_id=? AND path='b.txt'",
      )
      .get(fourth.runId).version,
    2,
  );
});
test("unchanged validated manifests do not write snapshots; missing timestamps still require byte verification", (t) => {
  const { store, corpus } = setup(t);
  const m = manifest([meta("a", "a.txt", 1)]);
  const id = corpus.begin(m).run.id;
  corpus.received(id, "libfile_a", m.files[0], sha("a"));
  const initialReceipt = corpus.commit(id, m);
  assert.equal(initialReceipt.notify, true);
  assert.equal(initialReceipt.changed, 1);
  const writes = () => store.db.prepare("SELECT total_changes() n").get().n;
  const before = writes();
  assert.equal(corpus.begin(m).run.id, id);
  const replayReceipt = corpus.commit(id, m);
  assert.equal(replayReceipt.notify, false);
  assert.equal(replayReceipt.replayed, true);
  assert.equal(replayReceipt.changed, 1);
  const historicalReceipt = JSON.parse(corpus.status(id).run.receipt);
  assert.equal(historicalReceipt.notify, true);
  assert.equal(historicalReceipt.replayed, false);
  assert.equal(writes(), before);
  const unknown = manifest([meta("a", "a.txt", 1, { modifiedAt: null })]);
  const second = corpus.begin(unknown).run.id;
  assert.equal(corpus.status(second).missing.length, 1);
  corpus.received(second, "libfile_a", unknown.files[0], sha("a"));
  assert.equal(corpus.commit(second, unknown).changed, 0);
  const third = corpus.begin(unknown).run.id;
  assert.notEqual(third, second);
  assert.equal(corpus.status(third).missing.length, 1);
  // Even a failed bulk insertion must leave no partial session or counter.
  const runs = store.db.prepare("SELECT count(*) n FROM corpus_runs").get().n;
  store.db.exec(
    "CREATE TRIGGER fail_insert BEFORE INSERT ON corpus_entries BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  assert.throws(
    () => corpus.begin(manifest([meta("b", "b.txt", 1)])),
    /fixture/,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_runs").get().n,
    runs,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_progress").get().n,
    runs,
  );
});
test("complete snapshots: nullable source versions, resumes, atomic release, late completion, history and concurrent runs", (t) => {
  const { store, corpus: c } = setup(t);
  const m = manifest([
    meta("a", "rapport.md", 1),
    meta("b", "Sources/source.pdf", 1),
  ]);
  assert.equal(c.catalog().snapshot, null);
  assert.equal(c.find("x"), null);
  assert.equal(c.status().run, null);
  const id = c.begin(m, new Date("2026-10-24T16:00Z")).run.id;
  assert.equal(c.begin(m).run.id, id);
  assert.equal(c.status(id).counts.total, 2);
  assert.throws(() => c.expected(id, "a", {}), /NOT_IN_MANIFEST/);
  assert.throws(
    () => c.received(id, "libfile_a", { ...m.files[0], bytes: 2 }, sha("a")),
    /SOURCE_CHANGED/,
  );
  assert.throws(
    () => c.received(id, "libfile_a", m.files[0], "bad"),
    /INVALID_SHA/,
  );
  c.received(id, "libfile_a", m.files[0], sha("a"));
  assert.throws(
    () => c.received(id, "libfile_a", m.files[0], sha("b")),
    /CONTENT_CONFLICT/,
  );
  assert.throws(() => c.commit(id, m), /INCOMPLETE/);
  assert.equal(c.publishDue(new Date("2026-10-24T18:00Z")), null);
  assert.equal(c.catalog().snapshot, null);
  c.received(id, "libfile_b", m.files[1], sha("b"));
  assert.throws(() => c.commit(id, manifest([m.files[0]])), /SOURCE_CHANGED/);
  const receipt = c.commit(id, m, new Date("2026-10-24T18:10Z"));
  assert.equal(receipt.releaseAt, "2026-10-24T18:10:00.000Z");
  assert.equal(receipt.changed, 2);
  assert.throws(() => c.catalog(id), /NOT_PUBLISHED/);
  assert.equal(c.commit(id, m).replayed, true);
  assert.equal(c.publishDue(new Date("2026-10-24T18:11Z")), id);
  assert.deepEqual(c.catalog().folders, ["Sources/"]);
  assert.equal(c.catalog(id, "Sources/").files.length, 1);
  assert.equal(c.catalog(id, "", "pdf").total, 1);
  assert.equal(c.find("rapport.md").sha256, sha("a"));
  assert.equal(c.publishDue(new Date("2026-10-24T18:12Z")), null);
  assert.throws(() => c.status("wrong"), /NOT_FOUND/);
  assert.throws(() => c.expected(id, "libfile_a", m.files[0]), /CLOSED/);
  const next = structuredClone(m);
  next.files[0].modifiedAt = "2026-10-25T10:00:00Z";
  next.files[0].transportId = "new";
  const n = c.begin(next, new Date("2026-10-25T11:00Z")).run.id;
  assert.equal(c.status(n).counts.received, 1);
  const concurrent = structuredClone(next);
  concurrent.files[0].transportId = "other";
  const rival = c.begin(concurrent).run.id;
  c.received(n, "libfile_a", next.files[0], sha("c"));
  c.commit(n, next, new Date("2026-10-25T12:00Z"));
  assert.throws(() => c.commit(rival, concurrent), /BASE_CHANGED/);
  assert.equal(c.publishDue(new Date("2026-10-25T18:59Z")), null);
  assert.equal(c.publishDue(new Date("2026-10-25T19:00Z")), n); // DST has changed.
  assert.equal(c.find("rapport.md").version, 2);
  assert.equal(c.history("libfile_a").length, 2);
  assert.throws(() => c.begin(m), /STALE_SOURCE/);
  const same = c.begin(next).run.id;
  assert.equal(same, n);
  assert.equal(c.status(same).missing.length, 0);
  assert.equal(
    c.commit(same, next, new Date("2026-10-25T20:00Z")).notify,
    false,
  );
  assert.equal(c.commit(same, next).replayed, true);
  c.publishDue(new Date("2026-10-25T20:01Z"));
  assert.equal(c.history("libfile_a").length, 2);
  assert.equal(store.pendingCount(), 0);
});
test("manual corpus publication requires an administrator and the latest complete run, preserves staging and replays safely", async (t) => {
  const { store, corpus } = setup(t);
  let now = new Date("2026-10-25T08:00:00Z");
  assert.equal(corpus.pending(), null);
  const m = manifest([meta("a", "audit.md", 1)]);
  const first = corpus.begin(m, now).run.id;
  corpus.received(first, m.files[0].libraryId, m.files[0], sha("a"));
  assert.equal(corpus.pending(), null);
  const app = createApp({
    store,
    token: "a".repeat(32),
    viewerToken: "b".repeat(32),
    clock: () => now,
    corpusAccess: { corpus, blobs: { get: async () => null } },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = { authorization: "Bearer " + "a".repeat(32) };
  const publish = (corpusRunId, headers = admin) =>
    fetch(base + "/api/admin/publish", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ corpusRunId }),
    });
  assert.equal((await publish(first)).status, 400);
  corpus.commit(first, m, now);
  const secondManifest = manifest([...m.files, meta("b", "nouveau.md", 1)]);
  const second = corpus.begin(secondManifest, now).run.id;
  corpus.received(
    second,
    secondManifest.files[1].libraryId,
    secondManifest.files[1],
    sha("b"),
  );
  corpus.commit(second, secondManifest, now);
  assert.equal(corpus.begin(secondManifest, now).run.id, second);
  const stagingManifest = structuredClone(secondManifest);
  stagingManifest.files[0].transportId += "-next";
  const staging = corpus.begin(stagingManifest, now).run.id;
  store.import([{ sourceKey: "note.md", content: "Separate note" }], now);
  const status = await (
    await fetch(base + "/api/admin/status", { headers: admin })
  ).json();
  assert.deepEqual(status.corpusPending, {
    runId: second,
    files: 2,
    releaseAt: "2026-10-25T19:00:00.000Z",
  });
  assert.equal((await publish(second, {})).status, 401);
  const login = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "b".repeat(32) }),
  });
  assert.equal(
    (
      await publish(second, {
        cookie: login.headers.get("set-cookie").split(";")[0],
      })
    ).status,
    401,
  );
  assert.equal(
    (await publish(second, { ...admin, origin: "https://other.example" }))
      .status,
    403,
  );
  assert.equal((await publish(null)).status, 400);
  assert.equal(
    (await (await publish(first)).json()).error,
    "CORPUS_HEAD_CHANGED",
  );
  assert.equal(corpus.status().published, null);
  const response = await publish(second);
  assert.equal(response.status, 200);
  const receipt = (await response.json()).corpusPublication;
  assert.deepEqual(receipt, {
    runId: second,
    files: 2,
    publishedAt: now.toISOString(),
    replayed: false,
  });
  assert.equal(corpus.status(first).run.state, "published");
  assert.equal(corpus.status(second).run.state, "published");
  assert.equal(corpus.status(staging).run.state, "staging");
  assert.equal(corpus.catalog().corpusTotal, 2);
  assert.equal(corpus.pending(), null);
  assert.equal(store.pendingCount(), 1);
  now = new Date("2026-10-25T08:01:00Z");
  assert.deepEqual((await (await publish(second)).json()).corpusPublication, {
    ...receipt,
    replayed: true,
  });
  assert.equal((await publish(first)).status, 400);
  assert.equal(corpus.publishDue(new Date("2026-10-25T19:00Z")), null);
  // Later completed transfers still use their normal release time.
  corpus.received(
    staging,
    stagingManifest.files[0].libraryId,
    stagingManifest.files[0],
    sha("a"),
  );
  corpus.commit(staging, stagingManifest, now);
  assert.equal(corpus.publishDue(new Date("2026-10-25T18:59Z")), null);
  assert.equal(corpus.publishDue(new Date("2026-10-25T19:00Z")), staging);
  assert.equal((await (await publish(undefined)).json()).publication.count, 1);
});
test("manifest rejects incomplete, duplicate, escaped and outside paths; absent revision stays null", () => {
  const f = meta("a", "Sources/épreuve (1).bin", 113465380);
  assert.equal(parseCorpusManifest(manifest([f])).files[0].revision, null);
  for (const p of ["../x", "a/../x", "/root", "a\\b", "a//b", "a\0b", "a/."])
    assert.equal(safeCorpusPath(p), false);
  for (const invalid of [
    { ...manifest([f]), complete: false },
    manifest([f, f]),
    manifest([f, { ...f, libraryId: "libfile_b" }]),
    manifest([{ ...f, bytes: 300 * 1024 * 1024 }]),
    manifest([{ ...f, revision: "unknown" }]),
  ])
    assert.throws(() => parseCorpusManifest(invalid));
  assert.deepEqual(resolveCorpusLink("a/b.md", "../c.md#titre"), {
    path: "c.md",
    fragment: "titre",
  });
  assert.equal(resolveCorpusLink("a.md", "../escape"), null);
  assert.equal(resolveCorpusLink("a.md", "https://example.com"), null);
  assert.equal(resolveCorpusLink("a.md", "//example.com"), null);
  assert.equal(resolveCorpusLink("a.md", "%zz"), null);
  assert.deepEqual(
    resolveCorpusLink("a.md", "/Été/Élé/A/note.md".normalize("NFC"), [
      "/Été/Élé".normalize("NFD"),
      "/Été/Élé/A".normalize("NFC"),
    ]),
    { path: "note.md", fragment: "" },
  );
  // The root matches both forms of its accents; the rest is kept as written.
  for (const [root, link] of [
    ["NFC", "NFD"],
    ["NFD", "NFC"],
  ]) {
    const folder = "/Élan/Été".normalize(root);
    const name = "é/ô.md".normalize(link);
    assert.deepEqual(
      resolveCorpusLink("a.md", `${folder.normalize(link)}/${name}`, [
        "/",
        folder,
      ]),
      { path: name, fragment: "" },
    );
  }
  assert.equal(resolveCorpusLink("a.md", "/other"), null);
  assert.deepEqual(resolveCorpusLink("a/b.md", "#ici"), {
    path: "a/b.md",
    fragment: "ici",
  });
  assert.deepEqual(
    resolveCorpusLink("a/b.md", "/Corpus/Sources/a.pdf", ["/Corpus"]),
    {
      path: "Sources/a.pdf",
      fragment: "",
    },
  );
  assert.deepEqual(
    resolveCorpusLink(
      "a/b.md",
      "/Fonds%20ancien/Sources/%C3%A9preuve.md#r%C3%A9sum%C3%A9",
      ["/Corpus", "/Fonds ancien"],
    ),
    { path: "Sources/épreuve.md", fragment: "résumé" },
  );
  assert.deepEqual(resolveCorpusLink("a/b.md", "../Sources/"), {
    path: "Sources/",
    fragment: "",
  });
  assert.deepEqual(
    resolveCorpusLink("a/b.md", "/Fonds%20ancien", ["/Fonds ancien"]),
    {
      path: "",
      fragment: "",
    },
  );
});

test("corpus transfer validates the installed source folder and remembers its link root", (t) => {
  const { store, corpus } = setup(t);
  const m = manifest([meta("a", "a.txt", 1)]);
  m.folder = { id: "f".repeat(32), path: "/Fonds de test/Articles" };
  assert.throws(
    () => parseCorpusManifest(m, "e".repeat(32)),
    /INVALID_CORPUS_MANIFEST/,
  );
  assert.throws(
    () => parseCorpusManifest(m, m.folder.id, "/Autre"),
    /INVALID_CORPUS_MANIFEST/,
  );
  assert.doesNotThrow(() => parseCorpusManifest(m, m.folder.id, m.folder.path));
  const installed = createCorpus(store, m.folder.id, {
    folderPath: m.folder.path,
    linkRoots: ["/Fonds ancien"],
  });
  assert.deepEqual(installed.linkRoots(), ["/Fonds ancien", m.folder.path]);
  corpus.begin(m);
  assert.deepEqual(createCorpus(store).linkRoots(), [m.folder.path]);
  assert.deepEqual(
    resolveCorpusLink(
      "a.txt",
      "/Fonds%20de%20test/Articles/a.txt",
      corpus.linkRoots(),
    ),
    {
      path: "a.txt",
      fragment: "",
    },
  );
});

test("removed files remain historical, reappear with a new version, and known revisions cannot change bytes", (t) => {
  const { corpus: c } = setup(t);
  const a = meta("a", "audit.md", 1, { revision: "1" });
  const b = meta("b", "source.txt", 1);
  const save = (files, at) => {
    const m = manifest(files),
      id = c.begin(m, new Date(at)).run.id;
    for (const f of files) c.received(id, f.libraryId, f, sha(f.libraryId));
    const receipt = c.commit(id, m, new Date(at));
    c.publishDue(new Date(at));
    return receipt;
  };
  const first = save([a, b], "2026-10-24T21:00Z");
  const removed = save([a], "2026-10-25T21:00Z");
  assert.equal(removed.changed, 1);
  assert.equal(c.find("source.txt"), null);
  assert.equal(c.find("source.txt", first.runId).version, 1);
  save([a, b], "2026-10-26T21:00Z");
  assert.equal(c.find("source.txt").version, 2);
  const changed = { ...a, modifiedAt: "2026-10-27T10:00:00Z" };
  const id = c.begin(manifest([changed, b])).run.id;
  assert.throws(
    () => c.received(id, a.libraryId, changed, sha("different")),
    /REVISION_CONTENT_CONFLICT/,
  );
});
test("bulk pack validates complete membership and every byte before receipt; all extensions are retained", async (t) => {
  const { corpus: c } = setup(t);
  const f = meta("a", "Archives/test.py", 3);
  const id = c.begin(manifest([f])).run.id;
  const spec = {
    files: [{ libraryId: f.libraryId, metadataAfter: f, sha256: sha("abc") }],
  };
  const pack = (entries) =>
    zipEntries(
      entries.map(([name, data]) => [
        name,
        Buffer.from(data).toString("base64"),
      ]),
    );
  const good = pack([
    ["manifest.json", JSON.stringify(spec)],
    ["files/libfile_a", "abc"],
  ]);
  assert.equal((await readCorpusPack(good, c, id))[0].data.toString(), "abc");
  for (const b of [
    Buffer.from("bad"),
    Buffer.alloc(8 * 1024 * 1024 + 1),
    pack([["manifest.json", "{}"]]),
    pack([
      ["manifest.json", JSON.stringify(spec)],
      ["files/libfile_a", "wrong"],
    ]),
    pack([
      ["manifest.json", JSON.stringify(spec)],
      ["../escape", "abc"],
    ]),
    pack([
      ["manifest.json", JSON.stringify(spec)],
      ["files/libfile_a", "abc"],
      ["files/libfile_a", "abc"],
    ]),
  ])
    await assert.rejects(readCorpusPack(b, c, id));
  assert.equal(c.status(id).counts.received, 0);
});
test("authenticated browsing: HTML isolation, links, ZIP member provenance, downloads and absent targets", async (t) => {
  const { store, corpus } = setup(t);
  const objects = new Map();
  const originals = [
    ["audit.md", "# Titre\n[atlas](Sources/atlas.html)"],
    [
      "Sources/atlas.html",
      '<!doctype html><style>body{color:red}</style><img src="image.png"><a href="protocole.json">Protocole</a><a href="https://example.com">externe</a><base href="https://evil.test"><iframe src="https://evil.test"></iframe><form></form><meta http-equiv="refresh" content="0;url=https://evil.test"><script src="code.js"></script><link rel="stylesheet" href="style.css">',
    ],
    ["Sources/image.png", "image"],
    ["Sources/code.js", 'document.body.dataset.ok="yes"'],
    ["Sources/style.css", "body{color:blue}"],
    ["source.pdf", "%PDF"],
    ["raw.bin", "binary"],
    [
      "Sources/source.zip",
      zipEntries([
        ["protocole.json", Buffer.from('{"protocol":true}').toString("base64")],
        [
          "atlas.html",
          Buffer.from(
            '<style>body{background:url(image.png)}</style><img src="image.png"><a href="#local">Local</a><h1 id="local">Atlas</h1>',
          ).toString("base64"),
        ],
        ["image.png", Buffer.from("image").toString("base64")],
      ]),
    ],
  ];
  const m = manifest(
    originals.map(([path, content], i) =>
      meta("f" + i, path, Buffer.byteLength(content)),
    ),
  );
  const id = corpus.begin(m).run.id;
  originals.forEach(([, content], i) => {
    const bytes = Buffer.from(content);
    objects.set(blobKey(sha(bytes)), bytes);
    corpus.received(id, m.files[i].libraryId, m.files[i], sha(bytes));
  });
  corpus.commit(id, m, new Date("2026-10-24T15:00Z"));
  corpus.publishDue(new Date("2026-10-24T18:00Z"));
  let blobReads = 0;
  const access = {
    corpus,
    blobs: {
      async get(key, range) {
        blobReads++;
        const b = objects.get(key);
        if (!b) return null;
        const data = range
          ? b.subarray(range.offset, range.offset + range.length)
          : b;
        return { body: new Response(data).body, size: data.length };
      },
    },
  };
  const app = createApp({
    store,
    token: "a".repeat(32),
    viewerToken: "b".repeat(32),
    corpusAccess: access,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, auth = true) =>
    fetch(base + path, {
      headers: auth
        ? {
            authorization: "Bearer " + "a".repeat(32),
            "Sec-Fetch-Dest": "iframe",
            "Sec-Fetch-Site": "same-origin",
          }
        : {},
    });
  assert.equal((await get("/api/corpus", false)).status, 401);
  assert.equal((await get("/api/corpus")).status, 200);
  assert.equal((await get("/api/corpus?snapshot=bad")).status, 404);
  const u = (path, mode = "info", member = "") =>
    "/api/corpus/file?" +
    new URLSearchParams({ path, mode, ...(member ? { member } : {}) });
  assert.equal((await (await get(u("audit.md"))).json()).version, 1);
  assert.match(
    (await (await get(u("audit.md", "text"))).json()).body,
    /# Titre/,
  );
  const html = await get(u("Sources/atlas.html", "html"));
  assert.equal(html.status, 200);
  assert.match(
    html.headers.get("content-security-policy"),
    /sandbox allow-scripts/,
  );
  const body = await html.text();
  assert.match(body, /data:image\/png;base64/);
  assert.match(body, /data-cahier-path="Sources\/protocole.json"/);
  assert.doesNotMatch(body, /<base|<iframe|<form|http-equiv/);
  assert.match(body, /data-cahier-path/);
  for (const [path, member] of [
    ["Sources/atlas.html", ""],
    ["Sources/source.zip", "atlas.html"],
  ]) {
    for (const metadata of [
      {},
      { "Sec-Fetch-Dest": "document", "Sec-Fetch-Site": "same-origin" },
      { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" },
    ]) {
      const direct = await fetch(base + u(path, "html", member), {
        redirect: "manual",
        headers: { authorization: "Bearer " + "a".repeat(32), ...metadata },
      });
      assert.equal(direct.status, 303);
      const destination = new URL(direct.headers.get("location"), base);
      assert.equal(destination.origin, base);
      assert.equal(destination.pathname, "/corpus");
      const reader = destination.searchParams;
      assert.equal(reader.get("path"), path);
      assert.equal(reader.get("snapshot"), id);
      assert.equal(reader.get("member"), member || null);
      assert.match(direct.headers.get("cache-control"), /no-store/);
      assert.match(direct.headers.get("vary"), /Sec-Fetch-Dest/);
      assert.doesNotMatch(await direct.text(), /<script/);
    }
  }
  assert.equal((await get(u("missing"))).status, 404);
  assert.equal((await get(u("source.pdf", "text"))).status, 415);
  assert.equal((await get(u("audit.md", "html"))).status, 422);
  assert.match(
    (await get(u("source.pdf", "view"))).headers.get("content-disposition"),
    /^inline/,
  );
  assert.equal(await (await get(u("raw.bin", "download"))).text(), "binary");
  const members = await (await get(u("Sources/source.zip", "members"))).json();
  assert.equal(members.members[0].path, "protocole.json");
  const readsBeforeArchivePreview = blobReads;
  const archivedHtml = await get(u("Sources/source.zip", "html", "atlas.html"));
  assert.equal(archivedHtml.status, 200);
  const archiveBody = await archivedHtml.text();
  assert.equal(blobReads - readsBeforeArchivePreview, 1);
  assert.match(archiveBody, /data:image\/png;base64/);
  assert.match(archiveBody, /href="#local"/);
  assert.match(
    (await get(u("Sources/source.zip", "view", "image.png"))).headers.get(
      "content-disposition",
    ),
    /^inline/,
  );
  const found = await (
    await get("/api/corpus/locate?path=Sources/protocole.json")
  ).json();
  assert.equal(found.matches[0].archivePath, "Sources/source.zip");
  const info = await (
    await get(u("Sources/source.zip", "info", "protocole.json"))
  ).json();
  assert.equal(info.archivePath, "Sources/source.zip");
  assert.equal(
    (
      await (
        await get(u("Sources/source.zip", "text", "protocole.json"))
      ).json()
    ).body,
    '{"protocol":true}',
  );
  assert.match(
    (
      await get(u("Sources/source.zip", "download", "protocole.json"))
    ).headers.get("content-disposition"),
    /^attachment/,
  );
  assert.equal(
    (await get(u("Sources/source.zip", "info", "absent"))).status,
    422,
  );
  assert.equal((await get(u("audit.md", "info", "absent"))).status, 422);
  await assert.rejects(boundedBody(new Response("too big").body, 1));
  const missingImage = await renderCorpusHtml(
    '<img src="missing.png"><img src="data:image/png;base64,AA==">',
    "Sources/a.html",
    id,
    access,
  );
  assert.match(missingImage, /fichier absent/);
  objects.delete(blobKey(sha("binary")));
  assert.equal((await get(u("raw.bin", "download"))).status, 422);
});
test("HTML previews stay proportional to the size of the original", async () => {
  const render = (html, files = {}) =>
    renderCorpusHtml(html, "folder/page.html", "snapshot", {
      corpus: {
        find: (path) =>
          path in files
            ? {
                path,
                bytes: files[path].length,
                sha256: encodeURIComponent(path),
              }
            : null,
      },
      blobs: {
        get: async (key) => ({
          body: new Response(
            files[decodeURIComponent(key.split("/").at(-1))] || "",
          ).body,
        }),
      },
    });
  // Each of these took from ten seconds to minutes.
  const started = performance.now();
  const removed = await render(
    "<p>avant</p>" + "<embed>".repeat(60_000) + "<p>après</p>",
  );
  assert.match(removed, /<p>avant<\/p><p>après<\/p>/);
  for (const css of [
    "url(".repeat(40_000),
    "url(" + " ".repeat(100_000),
    'url("'.repeat(20_000) + "url('".repeat(20_000),
  ])
    assert.ok((await render(`<style>${css}</style>`)).includes(css));
  assert.ok(performance.now() - started < 5_000);

  await assert.rejects(
    render(denseHtml),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  // A few reopened elements must not repeat a long attribute without bound.
  await assert.rejects(
    render(`<p><b title="${"t".repeat(100_000)}">` + "<p>x".repeat(10_000)),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  // Short attributes take memory too.
  const attributes = Array.from({ length: 58 }, (_, i) => ` a${i}`).join("");
  await assert.rejects(
    render(`<br${attributes}>`.repeat(70_000)),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  // So do texts and comments.
  await assert.rejects(
    render("<!>a".repeat(1_300_000)),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  // Each path is looked up once, and a page cannot ask for an endless number.
  const images = (count, name) =>
    Array.from({ length: count }, (_, i) => `<img src="${name(i)}">`).join("");
  let lookups = 0;
  const counted = (html) =>
    renderCorpusHtml(html, "folder/page.html", "snapshot", {
      corpus: {
        find: () => {
          lookups++;
          return null;
        },
      },
    });
  await counted(images(30_000, () => "same.png"));
  assert.equal(lookups, 1);
  await counted(images(60_000, (i) => `${i}.png`));
  await assert.rejects(
    counted(images(100_001, (i) => `${i}.png`)),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  // A repeated resource is read once.
  let reads = 0;
  const repeated = await render(
    images(3, () => "a.png"),
    {
      get "folder/a.png"() {
        reads++;
        return "i";
      },
    },
  );
  assert.equal(repeated.match(/data:image\/png;base64,aQ==/g).length, 3);
  assert.equal(reads, 2); // its size, then its body
  // A tree too deep to walk is refused, whether or not its elements load files.
  for (const element of ["<div>", "<b style=a>"])
    await assert.rejects(
      render(element.repeat(60_000)),
      /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
    );
  assert.match(await render("<div>".repeat(4_900) + "fin"), /fin/);
  assert.match(
    await render("<p><b><i>" + "<p>x".repeat(1_000)),
    /(<p><b><i>x<\/i><\/b><\/p>){999}/,
  );
});
test("preview style sheets embed every kind of url()", async () => {
  const requested = [];
  const css = (text) =>
    renderCorpusHtml(
      `<style>${text}</style>`,
      "folder/page.html",
      "snapshot",
      { corpus: {} },
      async (path) => {
        requested.push(path);
        return { bytes: Buffer.from("i"), mime: "image/png" };
      },
    );
  const embedded = 'url("data:image/png;base64,aQ==")';
  assert.ok(
    (
      await css(
        `a{b:url(a.png)}a{b:URL( "b c.png" )}a{b:url('d).png')}a{b:url( e.png\n)}`,
      )
    ).includes(`a{b:${embedded}}`.repeat(4)),
  );
  assert.deepEqual(requested, [
    "folder/a.png",
    "folder/b c.png",
    "folder/d).png",
    "folder/e.png",
  ]);
  for (const kept of ["url(#a)", "url(data:x)", "url(a b)", 'url("a" b)'])
    assert.ok((await css(kept)).includes(`<style>${kept}</style>`));
  // An unclosed reference stays as written and hides none of the next ones.
  assert.ok(
    (await css("a{b:url(x\n}c{d:url(e.png)}")).includes(
      `a{b:url(x\n}c{d:${embedded}}`,
    ),
  );
  assert.ok(
    (await css('a{b:url(}c{d:url("b c.png")}')).includes(
      `a{b:url(}c{d:${embedded}}`,
    ),
  );
  assert.equal(requested.length, 6);
});
test("archive HTML resources are cached and bounded by resolved path", async () => {
  const requested = [];
  const html = await renderCorpusHtml(
    '<img src="same.png"><img src="./same.png"><img src="missing.png"><img src="./missing.png"><img src="empty.png"><img src="./empty.png">',
    "folder/page.html",
    "snapshot",
    { corpus: {} },
    async (path, remainingBytes) => {
      requested.push({ path, remainingBytes });
      if (path.endsWith("same.png"))
        return { bytes: Buffer.from("image"), mime: "image/png" };
      if (path.endsWith("empty.png"))
        return { bytes: Buffer.alloc(0), mime: "image/png" };
      return null;
    },
  );
  assert.deepEqual(
    requested.map(({ path }) => path),
    ["folder/same.png", "folder/missing.png", "folder/empty.png"],
  );
  assert.equal(html.match(/data:image\/png;base64,aW1hZ2U=/g).length, 2);
  assert.equal(html.match(/fichier absent/g).length, 2);
  assert.ok(requested.every(({ remainingBytes }) => remainingBytes > 0));

  const attempted = [];
  const render = (count, resource) =>
    renderCorpusHtml(
      Array.from(
        { length: count },
        (_, index) => `<img src="resource-${index}.png">`,
      ).join(""),
      "folder/page.html",
      "snapshot",
      { corpus: {} },
      async (path) => {
        attempted.push(path);
        return resource;
      },
    );
  const empty = { bytes: Buffer.alloc(0), mime: "image/png" };
  // A gallery stays readable, and missing members cost nothing to look up.
  await render(2_000, empty);
  await render(3_000, null);
  attempted.length = 0;
  await assert.rejects(
    render(2_500, empty),
    /PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL/,
  );
  assert.equal(attempted.length, 2_001);
});
