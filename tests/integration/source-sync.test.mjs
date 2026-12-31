import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { createApp } from "../../server/app.ts";
import { CorpusError, createCorpus } from "../../server/corpus.ts";
import { CorpusSourceError } from "../../server/corpus-sources/source.ts";
import { directorySource } from "../../server/corpus-sources/directory.ts";
import { configuredCorpusSource } from "../../server/corpus-sources/index.ts";
import { nodeCorpus } from "../../server/node-corpus.ts";
import { createCorpusSync, sourceIdentity } from "../../server/source-sync.ts";
import { openStore } from "../../server/store.ts";

const token = "a".repeat(32);
const reader = "b".repeat(32);
const requestAsAdmin = { authorization: `Bearer ${token}` };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cahier-source-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const directory = join(root, "input");
  const state = join(root, "state");
  await mkdir(directory);
  await mkdir(state);
  return { directory, state, db: join(state, "cahier.sqlite") };
}

async function waitForJob(sync) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const job = sync.status().job;
    if (job?.state === "complete" || job?.state === "failed") return job;
    await setTimeout(10);
  }
  assert.fail("La synchronisation n’a pas rendu de résultat.");
}

test("the Node profile imports, publishes and reopens the configured corpus", async (t) => {
  const { directory, state, db } = await fixture(t);
  await writeFile(join(directory, "source.txt"), "Un texte expérimental.");
  await writeFile(join(directory, "pièces.zip"), "original fictif");
  const source = directorySource(directory);
  const store = openStore(db);
  const { access, sync } = await nodeCorpus(store, source, state);
  const app = createApp({
    store,
    token,
    viewerToken: reader,
    corpusAccess: access,
    corpusSync: sync,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const start = () =>
    fetch(`${url}/api/admin/corpus-sync`, {
      method: "POST",
      headers: requestAsAdmin,
    });
  assert.equal(
    (await fetch(`${url}/api/admin/corpus-sync`, { method: "POST" })).status,
    401,
  );
  assert.equal((await start()).status, 202);
  assert.equal((await waitForJob(sync)).state, "complete");
  const pending = access.corpus.pending();
  assert.equal(pending.files, 2);
  assert.equal(access.corpus.snapshot(), null);
  access.corpus.publishNow(pending.runId);
  const file = access.corpus.find("source.txt");
  const response = await fetch(
    `${url}/api/corpus/file?path=source.txt&mode=download`,
    {
      headers: requestAsAdmin,
    },
  );
  assert.equal(await response.text(), "Un texte expérimental.");
  assert.equal(access.corpus.find("pièces.zip").version, 1);
  await start();
  assert.equal((await waitForJob(sync)).state, "complete");
  assert.equal(access.corpus.pending(), null);
  assert.deepEqual(
    access.corpus.history(file.libraryId).map((entry) => entry.version),
    [1],
  );
  await sync.stop();
  store.close();
  const reopened = openStore(db);
  t.after(() => reopened.close());
  const resumed = await nodeCorpus(reopened, source, state);
  assert.equal(resumed.access.corpus.snapshot(), pending.runId);
  assert.equal(resumed.access.corpus.find("source.txt").sha256, file.sha256);
  await assert.rejects(
    nodeCorpus(reopened, { ...source, identity: "different" }, state),
    /CORPUS_SOURCE_MISMATCH/,
  );
});

test("the Node corpus uses the installation's staging, storage and index limits", async (t) => {
  const { directory, state, db } = await fixture(t);
  const original = "Document local";
  await writeFile(join(directory, "export.txt"), original);
  const store = openStore(db);
  const directoryAdapter = directorySource(directory);
  const source = {
    ...directoryAdapter,
    async inventory() {
      return (await directoryAdapter.inventory()).map((entry) => ({
        ...entry,
        bytes: null,
      }));
    },
    open(entry) {
      return directoryAdapter.open({
        ...entry,
        bytes: Buffer.byteLength(original),
      });
    },
  };
  const limits = {
    CAHIER_CORPUS_STORAGE_LIMIT: "8",
    CAHIER_CORPUS_DATABASE_LIMIT: "33554432",
    CAHIER_INDEX_TEXT_LIMIT: "4096",
    CAHIER_INDEX_DAILY_READ_LIMIT: "5000",
    CAHIER_INDEX_DAILY_WRITE_LIMIT: "3000",
  };
  const { access, sync } = await nodeCorpus(store, source, state, limits);
  t.after(async () => {
    await sync.stop();
    store.close();
  });
  const storage = access.storage();
  assert.equal(storage.fileLimit, 8);
  assert.equal(storage.databaseLimit, 33554432);
  assert.deepEqual(access.reading.status().limits, {
    fileBytes: 262144,
    textBytes: 4096,
    dailyReads: 5000,
    dailyWrites: 3000,
  });
  sync.queue();
  const job = await waitForJob(sync);
  assert.equal(job.error, "CORPUS_STORAGE_BUDGET_REACHED");
  assert.equal(access.corpus.pending(), null);
  assert.equal(access.storage().storedBytes, 0);
  await assert.rejects(
    nodeCorpus(store, source, state, {
      ...limits,
      CAHIER_INDEX_TEXT_LIMIT: "-1",
    }),
    /CAHIER_INDEX_TEXT_LIMIT_INVALID/,
  );
});

test("an interrupted transfer resumes verified files and rejects a changing inventory", async (t) => {
  const { state, db } = await fixture(t);
  const store = openStore(db);
  t.after(() => store.close());
  const opened = new Map();
  let interrupted = true;
  let mutate = false;
  let scans = 0;
  let revision = "initial";
  const records = ["a", "b"].map((id) => ({
    id,
    path: `${id}.txt`,
    revision,
    bytes: 1,
    mime: "text/plain",
    modifiedAt: null,
  }));
  const source = {
    kind: "directory",
    identity: "fixture",
    async inventory() {
      scans++;
      const current =
        mutate && scans % 2 === 0 ? "changed-during-import" : revision;
      return records.map((entry) => ({ ...entry, revision: current }));
    },
    async open(entry) {
      if (interrupted && opened.size) throw new Error("Échec simulé");
      opened.set(entry.id, (opened.get(entry.id) || 0) + 1);
      return new Response(entry.id).body;
    },
  };
  const { access, sync } = await nodeCorpus(store, source, state);
  t.after(() => sync.stop());
  sync.queue();
  assert.equal((await waitForJob(sync)).state, "failed");
  assert.equal(access.corpus.pending(), null);
  assert.equal(opened.size, 1);
  interrupted = false;
  sync.queue();
  assert.equal((await waitForJob(sync)).state, "complete");
  assert.deepEqual([...opened.values()], [1, 1]);
  const published = access.corpus.pending().runId;
  access.corpus.publishNow(published);
  revision = "opaque-new-revision";
  mutate = true;
  scans = 0;
  sync.queue();
  assert.equal(
    (await waitForJob(sync)).error,
    "SOURCE_CHANGED_REINVENTORY_REQUIRED",
  );
  assert.equal(access.corpus.snapshot(), published);
  assert.equal(access.corpus.pending(), null);
});

test("provider failures spaced by received files do not exhaust the retries", async (t) => {
  const { state, db } = await fixture(t);
  const store = openStore(db);
  t.after(() => store.close());
  let downloads = 0;
  const { sync } = await nodeCorpus(
    store,
    {
      kind: "directory",
      identity: "fixture",
      async inventory() {
        return Array.from({ length: 6 }, (_, index) => ({
          id: String(index),
          path: `${index}.txt`,
          revision: "1",
          bytes: 1,
          mime: "text/plain",
          modifiedAt: null,
        }));
      },
      async open({ id }) {
        if (++downloads % 2 === 0)
          throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
        return new Response(id).body;
      },
    },
    state,
  );
  t.after(() => sync.stop());
  sync.queue();
  let failures = 0;
  for (let attempt = 0; attempt < 500; attempt++) {
    const { job } = sync.status();
    if (["complete", "failed"].includes(job.state)) break;
    if (job.state === "queued" && job.retryAt) {
      failures++;
      sync.tick(new Date(job.retryAt));
    }
    await setTimeout(10);
  }
  assert.equal(sync.status().job.state, "complete");
  assert.equal(failures, 5);
});

test("a sync blocked by an open reading resumes without another request", async (t) => {
  const { state, db } = await fixture(t);
  const store = openStore(db);
  t.after(() => store.close());
  let revision = "1";
  let failures = 0;
  let inventories = 0;
  const { access, sync, tick } = await nodeCorpus(
    store,
    {
      kind: "directory",
      identity: "fixture",
      async inventory() {
        inventories++;
        return [
          {
            id: "a",
            path: "a.txt",
            revision,
            bytes: 8,
            mime: "text/plain",
            modifiedAt: null,
          },
        ];
      },
      async open() {
        if (failures-- > 0)
          throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
        return new Response(`version${revision}`).body;
      },
    },
    state,
    { CAHIER_CORPUS_STORAGE_LIMIT: "16" },
  );
  t.after(() => sync.stop());
  // Two versions fill the storage. Only the first one can be removed.
  for (revision of ["1", "2"]) {
    sync.queue();
    assert.equal((await waitForJob(sync)).state, "complete");
    access.corpus.publishNow(access.corpus.pending().runId);
  }
  const first = access.corpus.history(access.corpus.find("a.txt").libraryId)[1];
  const { sha256 } = access.corpus.find("a.txt", first.snapshot);
  const reading = await access.blobs.get(`sha256/${sha256}`);
  revision = "3";
  let now = new Date("2030-07-01T10:00:00Z");
  const settle = async () => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const { job } = sync.status();
      if (job.state !== "running") return job;
      await setTimeout(10);
    }
    assert.fail("La synchronisation n’a pas rendu de résultat.");
  };
  sync.queue();
  for (let wait = 0; wait < 5; wait++) {
    const job = await settle();
    assert.equal(job.error, "CORPUS_RETENTION_RETRY_REQUIRED");
    assert.equal(job.state, "queued");
    assert.ok(Date.parse(job.retryAt) > Date.parse(job.at));
    assert.equal(job.attempts, 0);
    now = new Date(Math.max(now, Date.parse(job.retryAt)) + 60_000);
    await tick(now);
  }
  assert.equal(access.storage().cleanup.retryAt, null);
  // The source is not read again as long as the reading blocks the cleanup.
  await settle();
  const read = inventories;
  await tick((now = new Date(now.getTime() + 3_600_000)));
  assert.equal((await settle()).state, "queued");
  assert.equal(inventories, read);
  await reading.body.cancel();
  // Waiting for space does not use up the retries of the source.
  failures = 1;
  for (let attempt = 0; attempt < 10; attempt++) {
    const job = await settle();
    if (job.state !== "queued") break;
    now = new Date(Math.max(now, Date.parse(job.retryAt)) + 60_000);
    await tick(now);
  }
  assert.equal(sync.status().job.state, "complete");
  assert.equal(access.corpus.pending().files, 1);
});

test("a sync without a cleanup date tries again after a default delay", async (t) => {
  const { directory, state, db } = await fixture(t);
  await writeFile(join(directory, "a.txt"), "a");
  const store = openStore(db);
  t.after(() => store.close());
  const source = directorySource(directory);
  const sync = await createCorpusSync({
    source,
    store,
    corpus: createCorpus(store, { sourceId: sourceIdentity(source) }),
    blobs: {
      prepare() {
        throw new CorpusError("CORPUS_RETENTION_RETRY_REQUIRED");
      },
    },
    staging: state,
    anticipate() {},
    cleanup: () => ({ state: "idle", retryAt: null }),
  });
  t.after(() => sync.stop());
  sync.queue();
  while (sync.status().job.state === "running") await setTimeout(10);
  const { job } = sync.status();
  assert.equal(job.state, "queued");
  assert.equal(Date.parse(job.retryAt) - Date.parse(job.at), 60_000);
});

test("a generic source cannot silently replace a legacy Work snapshot", async (t) => {
  const { state, db, directory } = await fixture(t);
  const store = openStore(db);
  t.after(() => store.close());
  createCorpus(store);
  store.setSetting("corpusHead", "existing-work-run");
  await assert.rejects(
    nodeCorpus(store, directorySource(directory), state),
    /CORPUS_SOURCE_MISMATCH/,
  );
  assert.equal(store.getSetting("corpusHead"), "existing-work-run");
});

test("the mounted source can be corrected before any run and is pinned afterward", async (t) => {
  const { directory, state, db } = await fixture(t);
  await writeFile(join(directory, "source.txt"), "source");
  const store = openStore(db);
  t.after(() => store.close());
  const mounted = (id) =>
    configuredCorpusSource({
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_DIR: directory,
      CORPUS_SOURCE_ID: id,
    });
  const mistaken = await nodeCorpus(store, mounted("first-bind"), state);
  await mistaken.sync.stop();
  const corrected = await nodeCorpus(store, mounted("correct-bind"), state);
  corrected.sync.queue();
  assert.equal((await waitForJob(corrected.sync)).state, "complete");
  await corrected.sync.stop();
  await assert.rejects(
    nodeCorpus(store, mounted("first-bind"), state),
    /CORPUS_SOURCE_MISMATCH/,
  );
});

test("the daily trigger follows Paris time and reuses a measured native export", async (t) => {
  const { state, db } = await fixture(t);
  const store = openStore(db);
  t.after(() => store.close());
  let downloads = 0;
  const source = {
    kind: "google-drive",
    identity: "fixture",
    async inventory() {
      return [
        {
          id: "file",
          path: "native.docx",
          revision: "1",
          bytes: null,
          modifiedAt: null,
          mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
      ];
    },
    async open() {
      downloads++;
      return new Response("export fictif").body;
    },
  };
  const runtime = await nodeCorpus(store, source, state);
  t.after(() => runtime.sync.stop());
  await runtime.tick(new Date("2030-07-01T17:29:59Z"));
  assert.equal(runtime.sync.status().job, null);
  await runtime.tick(new Date("2030-07-01T17:30:00Z"));
  const first = await waitForJob(runtime.sync);
  assert.equal(first.state, "complete");
  await runtime.tick(new Date("2030-07-01T18:00:00Z"));
  assert.equal(
    runtime.access.corpus.find("native.docx").bytes,
    Buffer.byteLength("export fictif"),
  );
  assert.deepEqual(runtime.sync.status().job, first);
  runtime.sync.queue();
  assert.equal((await waitForJob(runtime.sync)).state, "complete");
  assert.equal(downloads, 1);
  assert.equal(runtime.access.corpus.pending(), null);
});
