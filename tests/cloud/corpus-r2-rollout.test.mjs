import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sha } from "../../server/corpus.ts";
import { CORPUS_FOLDER } from "../../shared/corpus.ts";
import { createCloud } from "../helpers/cloud.mjs";
import { zipEntries } from "../helpers/library-bundle.mjs";

const slots = ["libfile_slot03", "libfile_slot04", "libfile_unchanged"];
const zip = (value) =>
  zipEntries([["source.txt", Buffer.from(value).toString("base64")]]);
const original = [
  zip("ancien 03"),
  zip("ancien 04"),
  Buffer.from("source stable"),
];
const revised = [zip("nouveau 03"), zip("nouveau 04"), original[2]];
const paths = ["Sources/lot03.zip", "Sources/lot04.zip", "Sources/source.txt"];
const manifestUrl = "https://files.example.test/manifest";

function manifest(contents, revision) {
  return {
    schema_version: 3,
    folder: { id: CORPUS_FOLDER, path: "/Lettre Maria" },
    complete: true,
    files: paths.map((path, i) => {
      const version = i === 2 ? 1 : revision;
      return {
        path,
        libraryId: slots[i],
        transportId: `file_${i}_${version}`,
        revision: String(version),
        bytes: contents[i].length,
        modifiedAt: `2026-10-${24 + version}T10:00:00Z`,
        mime: i === 2 ? "text/plain" : "application/zip",
      };
    }),
  };
}

async function prepareRollout(t) {
  const persistence = await mkdtemp(join(tmpdir(), "maria-corpus-r2-rollout-"));
  let contents = original;
  let current = manifest(contents, 1);
  const outboundService = async (request) => {
    const name = new URL(request.url).pathname.slice(1);
    if (name === "manifest") return Response.json(current);
    const i = slots.indexOf(name);
    return i < 0
      ? new Response(null, { status: 404 })
      : new Response(contents[i]);
  };
  let { mf, admin, reader } = createCloud({ persistence, outboundService });
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const credentials = { persistence, outboundService, admin, reader };
  const start = async (phase, publishedFirst = false) => {
    await mf.dispose();
    ({ mf } = createCloud({
      ...credentials,
      r2: true,
      oauth: {
        APP_ENV: "production",
        MARIA_CORPUS_FOLDER_ID: CORPUS_FOLDER,
        CORPUS_R2_SETTINGS: JSON.stringify({
          phase,
          publishedFirst,
          pilotFileIds: slots.slice(0, 2),
          limits: { bytes: 1024 * 1024, classA: 40, classB: 80 },
          accountUsage: {
            reviewedAt: new Date(Date.now() - 1000).toISOString(),
            bytes: 0,
            classA: 0,
            classB: 0,
          },
        }),
      },
    }));
    return stubOf();
  };
  const stubOf = async () => {
    const ns = await mf.getDurableObjectNamespace("ARCHIVE");
    return ns.get(ns.idFromName("lettre-maria"));
  };
  const sqlOf = () =>
    mf.unsafeGetDurableObjectStorage("lettre-maria", "MariaArchive", {
      name: "lettre-maria",
    });
  const markDue = async (runId) => {
    const db = await sqlOf();
    await db.exec(
      "UPDATE corpus_runs SET release_at=? WHERE id=?",
      "2020-01-01T00:00:00Z",
      runId,
    );
  };
  const release = async (stub, runId) => {
    await markDue(runId);
    await stub.publishDue();
    assert.equal((await stub.corpusOperation("status", {})).published, runId);
  };
  const upload = (stub, runId, index, digest = sha(contents[index])) =>
    stub.corpusOperation("file", {
      runId,
      libraryId: slots[index],
      url: "https://files.example.test/" + slots[index],
      metadataAfter: current.files[index],
      sha256: digest,
    });
  const commit = (stub, runId) =>
    stub.corpusOperation("commit", { runId, url: manifestUrl });
  const adminHeader = { authorization: `Bearer ${admin}` };
  const download = (index, headers = {}, snapshot) =>
    mf.dispatchFetch(
      "http://localhost/api/corpus/file?" +
        new URLSearchParams({
          path: paths[index],
          mode: "download",
          ...(snapshot ? { snapshot } : {}),
        }),
      { headers },
    );
  const operation = (action, runId, headers = adminHeader) =>
    mf.dispatchFetch(
      "http://localhost/api/admin/corpus-r2",
      action
        ? {
            method: "POST",
            headers: {
              ...headers,
              "content-type": "application/json",
            },
            body: JSON.stringify({ action, runId }),
          }
        : { headers },
    );
  const list = async () =>
    (await (await mf.getR2Bucket("CORPUS_R2")).list()).objects;

  const stub = await stubOf();
  const seeded = await stub.corpusOperation("begin", { url: manifestUrl });
  assert.ok(seeded.run, seeded.error);
  const seedId = seeded.run.id;
  for (const index of paths.keys()) {
    const result = await upload(stub, seedId, index);
    assert.ok(result.received, result.error);
  }
  assert.equal((await commit(stub, seedId)).changed, 3);
  await release(stub, seedId);

  return {
    stub,
    seedId,
    start,
    fetch: (...args) => mf.dispatchFetch(...args),
    reader,
    sqlOf,
    markDue,
    release,
    upload,
    commit,
    adminHeader,
    download,
    operation,
    list,
    bucket: () => mf.getR2Bucket("CORPUS_R2"),
    revise(revision = 2) {
      contents = revised;
      current = manifest(contents, revision);
    },
  };
}

test("private corpus R2 pilot preserves the previous publication and can migrate, cut over and roll back", async (t) => {
  const {
    seedId,
    start,
    fetch,
    reader,
    sqlOf,
    markDue,
    release,
    upload,
    commit,
    adminHeader,
    download,
    operation,
    list,
    bucket,
    revise,
  } = await prepareRollout(t);
  let stub = await start("pilot");
  const login = await fetch("http://localhost/api/session", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://cahier.example.test",
    },
    body: JSON.stringify({ token: reader }),
  });
  assert.equal(login.status, 200);
  const readerHeader = {
    cookie: login.headers.get("set-cookie").split(";")[0],
  };
  assert.equal((await operation(undefined, undefined, {})).status, 401);
  assert.equal((await operation("copy", undefined, readerHeader)).status, 401);
  assert.equal((await operation("cutover")).ok, false);
  const before = await (await operation()).json();
  assert.equal(before.phase, "pilot");
  assert.equal(before.pilotReady, false);
  assert.equal(before.rollbackRunId, seedId);
  assert.equal((await download(0)).status, 401);

  revise();
  const staged = await stub.corpusOperation("begin", { url: manifestUrl });
  assert.ok(staged.run, staged.error);
  assert.deepEqual(staged.counts, { total: 3, received: 1 });
  assert.equal(
    (await upload(stub, staged.run.id, 0, "0".repeat(64))).error,
    "FILE_INTEGRITY_CHECK_FAILED",
  );
  assert.equal((await upload(stub, staged.run.id, 0)).received, true);
  assert.equal((await commit(stub, staged.run.id)).error, "CORPUS_INCOMPLETE");
  assert.deepEqual(
    Buffer.from(await (await download(0, readerHeader)).arrayBuffer()),
    original[0],
  );
  assert.equal((await upload(stub, staged.run.id, 1)).received, true);
  assert.equal((await list()).length, 2);
  const pilotSql = await sqlOf();
  await pilotSql.exec(
    "INSERT INTO settings (key,value) VALUES ('corpusPublicationPaused','test')",
  );
  const received = await commit(stub, staged.run.id);
  assert.equal(received.changed, 2);
  assert.equal(received.published, false);
  const pilotObject = (await list()).find(({ key }) =>
    key.includes(sha(revised[0])),
  );
  assert.ok(pilotObject);
  const pilotBucket = await bucket();
  await pilotBucket.delete(pilotObject.key);
  await markDue(staged.run.id);
  await pilotSql.exec(
    "DELETE FROM settings WHERE key='corpusPublicationPaused'",
  );
  await stub.publishDue();
  assert.equal((await stub.corpusOperation("status", {})).published, seedId);
  const overview = await (
    await fetch("http://localhost/api/overview", {
      headers: adminHeader,
    })
  ).json();
  assert.equal(overview.librarySync.lastAttempt.code, "CORPUS_R2_READ_FAILED");
  assert.deepEqual(
    Buffer.from(await (await download(0, readerHeader)).arrayBuffer()),
    original[0],
  );
  await pilotBucket.put(pilotObject.key, revised[0], {
    sha256: sha(revised[0]),
    storageClass: "Standard",
  });
  await pilotSql.exec(
    "DELETE FROM settings WHERE key='corpusR2PublicationRetry'",
  );
  await release(stub, staged.run.id);
  assert.deepEqual(
    Buffer.from(await (await download(0, readerHeader)).arrayBuffer()),
    revised[0],
  );
  assert.deepEqual(
    Buffer.from(await (await download(1, readerHeader)).arrayBuffer()),
    revised[1],
  );
  assert.equal((await download(1)).status, 401);
  assert.equal((await (await operation()).json()).pilotReady, true);

  await start("migration");
  const inventory = (await (await operation()).json()).inventory;
  assert.deepEqual(
    [inventory.contents, inventory.verified, inventory.remaining],
    [5, 2, 3],
  );
  assert.equal((await operation("cutover")).ok, false);
  const [first, earlier, last] = original.map(sha).sort();
  const copyDigest = async (digest) => {
    const result = await operation("copy");
    assert.equal(result.ok, true);
    const receipt = await result.json();
    assert.equal(receipt.copied, true);
    assert.equal(receipt.sha256, digest);
    const sql = await sqlOf();
    const cursor = await sql.exec(
      "SELECT value FROM settings WHERE key='corpusR2MigrationCursor'",
    );
    assert.equal(cursor[0]?.value, `sha256/${digest}`);
  };
  await copyDigest(first);
  const migrationSql = await sqlOf();
  // Simulate a key that became eligible at the saved scan position.
  await migrationSql.exec(
    "UPDATE settings SET value=? WHERE key='corpusR2MigrationCursor'",
    `sha256/${earlier}`,
  );
  stub = await start("migration");
  await copyDigest(last);
  await copyDigest(earlier);
  assert.deepEqual(await (await operation("copy")).json(), { copied: false });
  const cutover = await operation("cutover");
  assert.equal(cutover.ok, true);
  const active = await cutover.json();
  assert.equal(active.readPreference, "r2");
  assert.equal(active.inventory.remaining, 0);
  assert.deepEqual(
    Buffer.from(await (await download(2, readerHeader)).arrayBuffer()),
    original[2],
  );
  const r2Copy = (await list()).find(({ key }) =>
    key.includes(sha(original[2])),
  );
  assert.ok(r2Copy);
  await (await bucket()).delete(r2Copy.key);
  assert.deepEqual(
    Buffer.from(await (await download(2, readerHeader)).arrayBuffer()),
    original[2],
  );

  const reverted = await operation("rollback-publication", seedId);
  assert.equal(reverted.ok, true);
  const fallback = await reverted.json();
  assert.equal(fallback.readPreference, "sqlite");
  assert.equal(fallback.publicationPaused, true);
  assert.equal((await stub.corpusOperation("status", {})).published, seedId);
  assert.deepEqual(
    Buffer.from(await (await download(0, readerHeader)).arrayBuffer()),
    original[0],
  );
});

test("the published cutover holds history until verification and routes only the approved release to R2", async (t) => {
  const {
    seedId,
    start,
    revise,
    release,
    upload,
    commit,
    operation,
    list,
    download,
    adminHeader,
  } = await prepareRollout(t);
  let stub = await start("pilot");
  const releaseRevision = async (version) => {
    revise(version);
    const staged = await stub.corpusOperation("begin", { url: manifestUrl });
    const id = staged.run.id;
    for (const index of [0, 1])
      assert.equal((await upload(stub, id, index)).received, true);
    assert.equal((await commit(stub, id)).changed, version === 2 ? 2 : 0);
    await release(stub, id);
    return id;
  };
  const current = await releaseRevision(2);
  stub = await start("migration", true);
  const status = async () => (await operation()).json();
  assert.equal((await operation("cutover-published", current, {})).status, 401);
  assert.equal((await operation("cutover-published", current)).ok, false);

  const copied = await stub.corpusR2CopyBatch("200:1", 1);
  assert.equal(copied.copied, 1);
  assert.equal((await list()).length, 3);
  assert.equal((await status()).inventory.remaining, 2);
  assert.equal((await operation("cutover-published", current)).ok, false);

  const checked = await stub.corpusR2CopyBatch("200:1", 2);
  assert.equal(checked.status, "published-ready");
  assert.equal(checked.downloads, 3);
  assert.equal((await list()).length, 3);
  assert.equal((await operation("cutover-published", seedId)).ok, false);
  const activated = await operation("cutover-published", current);
  assert.equal(activated.ok, true);
  const preferences = await activated.json();
  assert.equal(preferences.readPreference, "sqlite");
  assert.equal(preferences.publishedReadPreference, "r2");

  const classB = async () => (await status()).budget.operations.classB;
  const before = await classB();
  for (const snapshot of [seedId, current]) {
    const res = await download(2, adminHeader, snapshot);
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), original[2]);
    assert.equal(await classB(), before + Number(snapshot === current));
  }
  assert.equal((await (await operation("copy")).json()).copied, true);
  assert.equal((await status()).inventory.remaining, 1);

  const next = await releaseRevision(3);
  assert.equal((await status()).publishedReadPreference, "sqlite");
  const beforeHistorical = await classB();
  for (const snapshot of [current, next]) {
    const res = await download(2, adminHeader, snapshot);
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    assert.equal(await classB(), beforeHistorical);
  }
});

test("the R2 pilot can copy the two configured, unchanged published SQLite files", async (t) => {
  const {
    stub,
    start,
    revise,
    release,
    upload,
    commit,
    operation,
    list,
    download,
    adminHeader,
    fetch,
  } = await prepareRollout(t);
  revise();
  const staged = await stub.corpusOperation("begin", { url: manifestUrl });
  assert.ok(staged.run, staged.error);
  const runId = staged.run.id;
  for (const index of [0, 1]) {
    const result = await upload(stub, runId, index);
    assert.ok(result.received, result.error);
  }
  assert.equal((await commit(stub, runId)).changed, 2);
  await release(stub, runId);

  const pilot = await start("pilot");
  const unchanged = await pilot.corpusOperation("begin", { url: manifestUrl });
  assert.equal(unchanged.run.id, runId);
  assert.equal(unchanged.run.state, "published");
  assert.deepEqual(unchanged.missing, []);
  assert.equal((await upload(pilot, runId, 0)).error, "CORPUS_RUN_CLOSED");
  const before = await (await operation()).json();
  assert.equal(before.pilotReady, false);
  assert.equal(before.inventory.contents, 5);
  assert.equal((await list()).length, 0);

  const copied = [];
  for (let index = 0; index < 2; index++) {
    const result = await operation("copy");
    const receipt = await result.json();
    assert.equal(result.ok, true, receipt.error);
    assert.equal(receipt.copied, true);
    copied.push(receipt.sha256);
  }
  assert.deepEqual(new Set(copied), new Set(revised.slice(0, 2).map(sha)));
  assert.deepEqual(await (await operation("copy")).json(), { copied: false });
  const after = await (await operation()).json();
  assert.equal(after.pilotReady, true);
  assert.equal(after.inventory.verified, 2);
  assert.equal(after.inventory.remaining, 3);
  assert.equal(after.readPreference, "sqlite");
  assert.equal(after.rollbackRunId, runId);
  assert.equal((await operation("cutover")).ok, false);
  assert.equal((await list()).length, 2);
  const publication = await pilot.corpusOperation("status", {
    runId,
  });
  assert.deepEqual(publication.run, unchanged.run);
  assert.equal(publication.head, unchanged.head);
  assert.equal(publication.published, unchanged.published);
  for (const [index, bytes] of revised.entries()) {
    const result = await download(index, adminHeader);
    assert.equal(result.status, 200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  }

  assert.equal((await pilot.corpusR2CopyBatch("100:1")).status, "paused");
  const migration = await start("migration");
  const denied = await fetch("http://localhost/api/ops/corpus-r2-batch", {
    method: "POST",
    headers: adminHeader,
  });
  assert.equal(denied.status, 401);
  assert.equal((await list()).length, 2);

  const batch = await migration.corpusR2CopyBatch("100:1");
  const { status, copied: batchCount, bytes, verified } = batch;
  assert.deepEqual(
    { status, copied: batchCount, bytes, verified },
    {
      status: "exhausted",
      copied: 3,
      bytes: original.reduce((sum, bytes) => sum + bytes.length, 0),
      verified: 5,
    },
  );
  assert.equal((await (await operation()).json()).readPreference, "sqlite");
  assert.equal(
    (await migration.corpusOperation("status", {})).published,
    runId,
  );
  const resumed = await start("migration");
  assert.equal((await resumed.corpusR2CopyBatch("100:1")).status, "duplicate");
  assert.equal(
    (await resumed.corpusR2CopyBatch("100:1", 3)).reason,
    "CORPUS_R2_BATCH_SEQUENCE",
  );
  assert.equal(
    (await resumed.corpusR2CopyBatch("101:1")).reason,
    "CORPUS_R2_BATCH_COOLDOWN",
  );
  const second = await resumed.corpusR2CopyBatch("100:1", 2);
  assert.equal(second.status, "exhausted");
  assert.equal(second.copied, 0);
  assert.equal(
    (await resumed.corpusR2CopyBatch("100:1", 2)).status,
    "duplicate",
  );
  assert.equal((await list()).length, 5);
});
