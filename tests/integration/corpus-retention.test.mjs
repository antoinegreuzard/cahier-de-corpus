import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../../server/store.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import {
  CORPUS_DATABASE_BUDGET,
  createCorpusRetention,
} from "../../server/corpus-retention.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { createApp } from "../../server/app.ts";

const file = (id, content, revision = 1) => ({
  content,
  metadata: {
    libraryId: `libfile_${id}`,
    path: `${id}.txt`,
    transportId: `file_${id}_${revision}`,
    revision: String(revision),
    bytes: Buffer.byteLength(content),
    modifiedAt: new Date(Date.UTC(2026, 9, 24) + revision * 1000).toISOString(),
    mime: "text/plain",
  },
});
const manifest = (files) => ({
  schema_version: 3,
  folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
  complete: true,
  files: files.map((f) => f.metadata),
});

test("the SQLite writer uses the configured database limit", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const databaseBytes = CORPUS_DATABASE_BUDGET + 10;
  const blobs = createCorpusBlobs(
    store.db,
    undefined,
    () => databaseBytes,
    undefined,
    undefined,
    databaseBytes + 6,
  );
  await blobs.put(blobKey(sha("ample")), new Response("ample").body, 5);
  await assert.rejects(
    blobs.put(blobKey(sha("bordé")), new Response("bordé").body, 6),
    /CORPUS_STORAGE_BUDGET_REACHED/,
  );
});

function setup(t, { store: existingStore, background = false } = {}) {
  const store = existingStore ?? openStore();
  if (!existingStore) t.after(() => store.close());
  const corpus = createCorpus(store);
  const limits = { files: 100000, database: 1000000 };
  const retention = createCorpusRetention(store, () => 0, limits, {
    background,
  });
  const blobs = createCorpusBlobs(
    store.db,
    undefined,
    undefined,
    retention.makeRoom,
  );
  let clock = Date.UTC(2026, 9, 24, 21);
  async function save(files, publish = true) {
    const m = manifest(files),
      now = new Date((clock += 1000));
    const run = corpus.begin(m, now).run.id;
    for (const f of files) {
      await blobs.put(
        blobKey(sha(f.content)),
        new Response(f.content).body,
        f.metadata.bytes,
      );
      corpus.received(run, f.metadata.libraryId, f.metadata, sha(f.content));
    }
    corpus.commit(run, m, now);
    if (publish) corpus.publishDue(now);
    return run;
  }
  const stored = (content) =>
    !!store.db
      .prepare("SELECT 1 FROM corpus_blobs WHERE key=?")
      .get(blobKey(sha(content)));
  return { store, corpus, limits, retention, blobs, save, stored };
}

test("explicit root ZIP cleanup preserves nested shared bytes, pins, counters and immutable version evidence", async (t) => {
  const { store, corpus, retention, blobs, save, stored } = setup(t);
  const nested = file("nested", "shared"),
    unique = file("root", "unique"),
    shared = file("shared", "shared");
  nested.metadata.path = "Sources/official.zip";
  const run = await save([nested]);
  // Simulate root archives accepted by the pre-exclusion deployment.
  for (const f of [unique, shared]) {
    f.metadata.path = f.metadata.libraryId + ".ZIP";
    await blobs.put(
      blobKey(sha(f.content)),
      new Response(f.content).body,
      f.metadata.bytes,
    );
    store.db
      .prepare("INSERT INTO corpus_entries VALUES (?,?,?,?,?,?,?)")
      .run(
        run,
        f.metadata.libraryId,
        f.metadata.path,
        JSON.stringify(f.metadata),
        sha(JSON.stringify(f.metadata)),
        sha(f.content),
        1,
      );
  }
  assert.equal(corpus.catalog().corpusTotal, 1);
  assert.equal(corpus.find(unique.metadata.path, run), null);
  assert.deepEqual(corpus.history(unique.metadata.libraryId), []);
  const release = blobs.hold([blobKey(sha(unique.content))]);
  assert.throws(
    () => retention.removeRootArchives(blobs.pinned()),
    /CONTENT_BUSY/,
  );
  assert.equal(stored(unique.content), true);
  release();
  store.db.exec(
    "CREATE TRIGGER reject_root_prune BEFORE DELETE ON corpus_blobs BEGIN SELECT RAISE(ABORT, 'test abort'); END",
  );
  assert.throws(() => retention.removeRootArchives(), /test abort/);
  assert.equal(stored(unique.content), true);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_pruned_content").get().n,
    0,
  );
  store.db.exec("DROP TRIGGER reject_root_prune");
  const server = createApp({
    store,
    token: "a".repeat(32),
    corpusAccess: {
      corpus,
      blobs,
      removeRootArchives: () => retention.removeRootArchives(blobs.pinned()),
    },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/admin/corpus/root-archives`;
  const headers = { authorization: `Bearer ${"a".repeat(32)}` };
  assert.equal((await fetch(url, { method: "DELETE" })).status, 401);
  assert.equal(
    (
      await fetch(url, {
        method: "DELETE",
        headers: { ...headers, origin: "https://elsewhere.test" },
      })
    ).status,
    403,
  );
  const response = await fetch(url, { method: "DELETE", headers });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.contents, 1);
  assert.equal(result.bytes, 6);
  assert.equal(retention.status().fileBytes, 6);
  assert.equal(stored(unique.content), false);
  assert.equal(stored(shared.content), true);
  assert.equal(
    store.db
      .prepare("SELECT count(*) n FROM corpus_entries WHERE run_id=?")
      .get(run).n,
    3,
  );
  assert.equal(
    await new Response(
      (await blobs.get(blobKey(sha(shared.content)))).body,
    ).text(),
    "shared",
  );
  assert.equal(retention.removeRootArchives().contents, 0);
  assert.equal(
    JSON.parse(store.getSetting("corpusRootArchivesRemoved")).contents,
    1,
  );
});

test("pressure removes oldest replaced bytes only, stops when enough space is free and keeps version evidence", async (t) => {
  const { store, corpus, limits, retention, save, stored } = setup(t);
  const a1 = file("a", "oldest----"),
    a2 = file("a", "middle----", 2),
    a3 = file("a", "latest----", 3);
  const first = await save([a1]);
  await save([a2]);
  await save([a3]);
  assert.equal(retention.status().fileBytes, 30);
  retention.makeRoom(10);
  assert.equal(retention.status().lastPrune, null);
  limits.files = 35;
  retention.makeRoom(10);
  assert.equal(stored(a1.content), false);
  assert.equal(stored(a2.content), true);
  assert.equal(stored(a3.content), true);
  assert.deepEqual(
    corpus.history("libfile_a").map((h) => h.version),
    [3, 2],
  );
  assert.throws(() => corpus.find("a.txt", first), /VERSION_PRUNED/);
  assert.equal(corpus.find("a.txt").version, 3);
  assert.equal(retention.status().lastPrune.bytes, 10);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    2,
  );
  assert.equal(
    store.db
      .prepare("SELECT sha256 FROM corpus_entries WHERE run_id=?")
      .get(first).sha256,
    sha(a1.content),
  );
  const incoming = file("a", "next------", 4);
  await save([incoming]);
  assert.equal(corpus.find("a.txt").version, 4);
});

test("latest unique, removed and shared contents survive even when that prevents the import", async (t) => {
  const { corpus, limits, retention, save, stored } = setup(t);
  const a = file("a", "shared-old"),
    b = file("b", "shared-old"),
    removed = file("removed", "only-copy-");
  await save([a, b, removed]);
  await save([file("a", "new-a-----", 2), b]);
  limits.files = 30;
  assert.throws(() => retention.makeRoom(1), /STORAGE_BUDGET/);
  assert.equal(stored(a.content), true); // Still the current version of b.
  assert.equal(stored(removed.content), true); // Latest copy of a removed file.
  assert.equal(retention.status().lastPrune, null);
  assert.equal(corpus.find("b.txt").sha256, sha(b.content));
});

test("a pending replacement never authorizes deleting the last published version", async (t) => {
  const { corpus, limits, retention, save, stored } = setup(t);
  const a1 = file("a", "version-01"),
    a2 = file("a", "version-02", 2);
  await save([a1]);
  const ready = await save([a2], false);
  limits.files = 20;
  assert.throws(() => retention.makeRoom(1), /STORAGE_BUDGET/);
  assert.equal(stored(a1.content), true);
  assert.equal(stored(a2.content), true);
  corpus.publishDue(new Date("2026-10-24T22:00:00Z"));
  assert.equal(corpus.status().published, ready);
  retention.makeRoom(1);
  assert.equal(stored(a1.content), false);
});

test("active readers and upload packs pin bytes; superseded staging sessions do not pin forever", async (t) => {
  const { corpus, blobs, limits, retention, save, stored } = setup(t);
  const a1 = file("a", "version-01"),
    a2 = file("a", "version-02", 2);
  await save([a1]);
  const stale = corpus.begin(manifest([a1, file("other", "new")])).run.id;
  await save([a2]);
  assert.equal(corpus.status(stale).run.state, "superseded");
  limits.files = 20;
  const body1 = (await blobs.get(blobKey(sha(a1.content)))).body;
  const body2 = (await blobs.get(blobKey(sha(a1.content)))).body;
  await body1.cancel();
  assert.throws(
    () => retention.makeRoom(1, 1, blobs.pinned()),
    /STORAGE_BUDGET/,
  );
  await body2.cancel();
  const release = blobs.hold([blobKey(sha(a1.content))]);
  await assert.rejects(
    blobs.put(blobKey(sha("x")), new Response("x").body, 1),
    /STORAGE_BUDGET/,
  );
  release();
  release();
  await blobs.put(blobKey(sha("x")), new Response("x").body, 1);
  assert.equal(stored(a1.content), false);
  assert.equal(blobs.pinned().size, 0);
});

test("contents received by a superseded transfer are freed unless another version needs them", async (t) => {
  const { store, corpus, limits, retention, blobs, save, stored } = setup(t);
  const receive = async (run, item) => {
    await blobs.put(
      blobKey(sha(item.content)),
      new Response(item.content).body,
      item.metadata.bytes,
    );
    corpus.received(
      run,
      item.metadata.libraryId,
      item.metadata,
      sha(item.content),
    );
  };
  const a1 = file("a", "publié-1");
  const a2 = file("a", "publié-2", 2);
  const orphan = file("orphelin", "abandonné");
  const shared = file("commun", "partagé");
  await save([a1]);
  const stale = corpus.begin(
    manifest([a1, orphan, shared, file("manquant", "jamais reçu")]),
  ).run.id;
  await receive(stale, orphan);
  await receive(stale, shared);
  assert.equal(corpus.status(stale).run.state, "staging");
  limits.files = store.db
    .prepare("SELECT sum(bytes) n FROM corpus_blobs")
    .get().n;
  // A transfer that can still be resumed keeps what it received.
  assert.throws(() => retention.makeRoom(1), /STORAGE_BUDGET/);
  limits.files = 100000;
  const copy = file("copie", "partagé");
  await save([a2, copy]);
  assert.equal(corpus.status(stale).run.state, "superseded");
  const recoverable = orphan.metadata.bytes + a1.metadata.bytes;
  assert.equal(retention.status().recoverableBytes, recoverable);
  limits.files = retention.status().storedBytes - recoverable;
  retention.makeRoom(0);
  assert.equal(stored(orphan.content), false);
  assert.equal(stored(a1.content), false);
  assert.equal(stored(shared.content), true);
  assert.equal(stored(a2.content), true);
  // The same original can come back with a later transfer.
  limits.files = 100000;
  await save([a2, copy, orphan]);
  assert.equal(stored(orphan.content), true);
});

test("retained metadata is not reusable as content; a verified later revision can restore the same bytes", async (t) => {
  const { corpus, limits, retention, blobs, save, stored } = setup(t);
  const a1 = file("a", "version-01"),
    a2 = file("a", "version-02", 2),
    b = file("b", "b");
  await save([a1, b]);
  await save([a2, b]);
  await save([b]);
  limits.files = 21;
  retention.makeRoom(1);
  assert.equal(stored(a1.content), false);
  const reappeared = corpus.begin(manifest([a1, b]));
  assert.equal(reappeared.missing.length, 1);
  assert.equal(reappeared.missing[0].libraryId, "libfile_a");
  assert.throws(
    () =>
      corpus.received(
        reappeared.run.id,
        "libfile_a",
        a1.metadata,
        sha("conflict"),
      ),
    /REVISION_CONTENT_CONFLICT/,
  );
  const restored = file("a", a1.content, 3);
  await save([restored, b]);
  assert.equal(stored(a1.content), true);
  assert.equal(corpus.find("a.txt").version, 3);
  assert.equal(
    await new Response((await blobs.get(blobKey(sha(a1.content)))).body).text(),
    a1.content,
  );
});

test("bounded cleanup can resume and never deletes the last published version", async (t) => {
  const { corpus, limits, retention, save } = setup(t);
  for (let n = 1; n <= 35; n++)
    await save([file("a", String(n).padStart(2, "0"), n)]);
  limits.files = 2;
  assert.throws(() => retention.makeRoom(0), /RETENTION_RETRY_REQUIRED/);
  assert.equal(retention.status().lastPrune.contents, 32);
  retention.makeRoom(0);
  assert.equal(retention.status().fileBytes, 2);
  assert.deepEqual(
    corpus.history("libfile_a").map((h) => h.version),
    [35],
  );
});

test("background preflight uses the missing bytes and the configured storage thresholds", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const { corpus, limits, retention, save, stored } = setup(t, {
    store,
    background: true,
  });
  await save([file("a", "1".repeat(9))]);
  await save([file("a", "2".repeat(8), 2)]);
  await save([file("a", "3".repeat(7), 3)]);
  const current = file("a", "4".repeat(60), 4);
  await save([current]);
  limits.files = 100;
  const now = Date.parse("2026-10-25T18:00:00Z");
  const run = corpus.begin(manifest([current, file("next", "four")])).run.id;
  const laterTrigger = createCorpusRetention(store, () => 0, limits, {
    background: true,
    triggerPercent: 90,
    targetPercent: 70,
  });
  laterTrigger.anticipate(run, now);
  assert.equal(laterTrigger.next(), null);
  retention.anticipate(run, now);
  assert.equal(retention.status().cleanup.state, "running");
  assert.equal(retention.status().fileBytes, 84);
  retention.step(undefined, retention.next());
  const status = retention.status();
  assert.equal(status.cleanup.state, "idle");
  assert.equal(status.fileBytes, 67);
  assert.deepEqual(status.totalPruned, { contents: 2, bytes: 17 });
  assert.equal(stored("3".repeat(7)), true);
  assert.equal(retention.next(), null);
});

test("background cleanup accounts for shared and reserved bytes and stops at a permanent deficit", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const { corpus, limits, retention, save, stored } = setup(t, {
    store,
    background: true,
  });
  const prior = await save([file("a", "1234567890"), file("b", "1234567890")]);
  const current = await save([
    file("a", "a".repeat(90), 2),
    file("b", "a".repeat(90), 2),
  ]);
  limits.files = 110;
  store.db
    .prepare("INSERT INTO corpus_blob_uploads VALUES (?,?)")
    .run("active", 2);
  const now = Date.parse("2026-10-25T18:00:00Z");
  const pending = retention.status();
  assert.equal(pending.storedBytes, 100);
  assert.equal(pending.reservedBytes, 2);
  assert.equal(pending.freeBytes, 8);
  assert.equal(pending.recoverableBytes, 10);
  assert.equal(pending.protectedBytes, 90);
  store.db.prepare("DELETE FROM corpus_blob_uploads WHERE id=?").run("active");
  assert.throws(
    () => retention.makeRoom(25, 25, undefined, now),
    /CORPUS_RETENTION_RETRY_REQUIRED/,
  );
  retention.step(undefined, retention.next());
  const exhausted = retention.status();
  assert.equal(exhausted.cleanup.state, "capacity");
  assert.equal(exhausted.cleanup.deficitBytes, 5);
  assert.equal(exhausted.recoverableBytes, 0);
  assert.equal(exhausted.protectedBytes, 90);
  assert.deepEqual(exhausted.totalPruned, { contents: 1, bytes: 10 });
  assert.equal(retention.next(), null);
  assert.throws(
    () => retention.makeRoom(25, 25, undefined, now + 60_000),
    /CORPUS_STORAGE_BUDGET_REACHED/,
  );
  assert.equal(retention.next(), null);
  assert.equal(stored("a".repeat(90)), true);
  assert.equal(corpus.status().published, current);
  const evidence = store.db
    .prepare(
      "SELECT sha256,version FROM corpus_entries WHERE run_id=? ORDER BY library_id",
    )
    .all(prior);
  assert.deepEqual(
    evidence.map(({ sha256, version }) => ({ sha256, version })),
    [
      { sha256: sha("1234567890"), version: 1 },
      { sha256: sha("1234567890"), version: 1 },
    ],
  );
});

test("background cleanup waits for an active reader before pruning its old version", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const { limits, retention, blobs, save, stored } = setup(t, {
    store,
    background: true,
  });
  await save([file("a", "ancien")]);
  await save([file("a", "récent", 2)]);
  limits.files = 13;
  const stream = (await blobs.get(blobKey(sha("ancien")))).body;
  const now = Date.parse("2026-10-25T18:00:00Z");
  assert.throws(
    () => retention.makeRoom(1, 1, blobs.pinned(), now),
    /CORPUS_RETENTION_RETRY_REQUIRED/,
  );
  retention.step(blobs.pinned(), retention.next());
  assert.equal(retention.status(blobs.pinned()).cleanup.state, "running");
  assert.equal(retention.status(blobs.pinned()).protectedBytes, 13);
  assert.equal(retention.next(), null);
  assert.equal(stored("ancien"), true);
  assert.equal(await new Response(stream).text(), "ancien");
  assert.equal(retention.wake(now + 3_000), true);
  retention.step(blobs.pinned(), retention.next());
  assert.equal(retention.status().cleanup.state, "idle");
  assert.equal(stored("ancien"), false);
  assert.equal(stored("récent"), true);
});

test("background cleanup persists partial progress and defers daily quota failures until reset", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cahier-retention-"));
  const database = join(directory, "store.sqlite");
  let connection = openStore(database);
  t.after(() => {
    connection.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { limits, retention, save } = setup(t, {
    store: connection,
    background: true,
  });
  // Two passes are needed. The next batch hits a simulated Cloudflare write quota.
  for (let revision = 1; revision <= 35; revision++)
    await save([file("a", String(revision).padStart(2, "0"), revision)]);
  limits.files = 5;
  const now = Date.parse("2026-10-25T18:00:00Z");
  assert.throws(
    () => retention.makeRoom(2, 2, undefined, now),
    /CORPUS_RETENTION_RETRY_REQUIRED/,
  );
  retention.step(undefined, retention.next());
  assert.equal(retention.status().lastPrune.contents, 32);
  assert.deepEqual(retention.status().totalPruned, { contents: 32, bytes: 64 });
  assert.equal(retention.status().cleanup.state, "running");
  const secondPass = retention.next();
  connection.close();
  connection = openStore(database);
  const resumed = createCorpusRetention(connection, () => 0, limits, {
    background: true,
  });
  assert.equal(resumed.next(), secondPass);
  connection.db
    .exec(`CREATE TRIGGER quota_exhausted BEFORE DELETE ON corpus_blobs
    BEGIN SELECT RAISE(ABORT, 'exceeded allowed rows written'); END`);
  resumed.step(undefined, secondPass);
  const waiting = resumed.status();
  assert.equal(waiting.cleanup.state, "daily-quota");
  assert.equal(waiting.cleanup.quotaCode, "CORPUS_DAILY_WRITE_LIMIT");
  const reset = Date.parse("2026-10-26T00:00:01Z");
  assert.equal(resumed.next(), reset);
  // A refusal in the last second of the pause does not add a day to it.
  for (const kind of ["READ", "WRITE"])
    resumed.pauseForQuota(`CORPUS_DAILY_${kind}_LIMIT`, reset - 500);
  assert.equal(resumed.next(), reset);
  assert.throws(
    () => resumed.makeRoom(2, 2, undefined, secondPass + 1),
    /CORPUS_DAILY_WRITE_LIMIT/,
  );
  connection.db.exec("DROP TRIGGER quota_exhausted");
  resumed.step(undefined, reset - 1);
  assert.deepEqual(resumed.status().totalPruned, { contents: 32, bytes: 64 });
  resumed.step(undefined, reset);
  const complete = resumed.status();
  assert.equal(complete.lastPrune.contents, 2);
  assert.deepEqual(complete.totalPruned, { contents: 34, bytes: 68 });
  assert.equal(complete.storedBytes, 2);
  assert.equal(resumed.next(), null);
  resumed.makeRoom(2, 2, undefined, reset + 1);
  assert.equal(createCorpus(connection).find("a.txt").version, 35);
});

test("purging bytes and recording their absence is atomic on database errors", async (t) => {
  const { store, limits, retention, save, stored } = setup(t);
  await save([file("a", "old")]);
  await save([file("a", "new", 2)]);
  store.db.exec(
    "CREATE TRIGGER reject_prune BEFORE DELETE ON corpus_blobs BEGIN SELECT RAISE(ABORT, 'test abort'); END",
  );
  limits.files = 6;
  assert.throws(() => retention.makeRoom(1), /test abort/);
  assert.equal(stored("old"), true);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_pruned_content").get().n,
    0,
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM corpus_blob_chunks").get().n,
    2,
  );
});

test("database pressure includes manifest space and stops safely if retained metadata still fills it", async (t) => {
  const { store, save, stored } = setup(t);
  await save([file("a", "old")]);
  await save([file("a", "new", 2)]);
  const retention = createCorpusRetention(store, () => 100, {
    files: 1000,
    database: 110,
  });
  assert.throws(() => retention.makeRoom(0, 10), /STORAGE_BUDGET/);
  assert.equal(stored("old"), false);
  assert.equal(stored("new"), true);
  assert.equal(retention.status().databaseBytes, 100);
  assert.equal(retention.status().lastPrune.contents, 1);
});

test("old links return an explicit 410 after cleanup while the current document stays readable", async (t) => {
  const { store, corpus, blobs, limits, retention, save } = setup(t);
  const first = await save([file("a", "old")]);
  await save([file("a", "new", 2)]);
  limits.files = 6;
  retention.makeRoom(1);
  const server = createApp({
    store,
    token: "a".repeat(32),
    corpusAccess: { corpus, blobs },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const options = { headers: { authorization: `Bearer ${"a".repeat(32)}` } };
  const response = await fetch(
    base + `/api/corpus/file?path=a.txt&snapshot=${first}`,
    options,
  );
  assert.equal(response.status, 410);
  assert.equal((await response.json()).code, "CORPUS_VERSION_PRUNED");
  const latest = await fetch(
    base + "/api/corpus/file?path=a.txt&mode=text",
    options,
  );
  assert.equal(latest.status, 200);
  assert.equal((await latest.json()).body, "new");
});
