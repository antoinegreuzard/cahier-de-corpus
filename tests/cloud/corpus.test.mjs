import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createCloud } from "../helpers/cloud.mjs";
import { CORPUS_FOLDER } from "../../shared/corpus.ts";
import { sha } from "../../server/corpus.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";
import { CORPUS_STORAGE_BUDGET } from "../../server/corpus-retention.ts";

async function waitForStorage(stub, condition) {
  const deadline = Date.now() + 20_000;
  let storage;
  do {
    ({ storage } = await stub.corpusOperation("status", {}));
    if (condition(storage)) return storage;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(
    `Retention did not reach the expected state: ${JSON.stringify(storage)}`,
  );
}

test("SQLite corpus: stream above old file limit, reject corruption, restart, packs and atomic publication", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "maria-corpus-"));
  // Same byte size as the largest file in the supplied inventory.
  const big = Buffer.alloc(113_465_380, 31);
  const files = [
    {
      libraryId: "libfile_big",
      path: "Sources/large.bin",
      transportId: "file_big",
      revision: null,
      bytes: big.length,
      modifiedAt: "2026-10-24T15:00:00Z",
      mime: null,
    },
    {
      libraryId: "libfile_page",
      path: "atlas.html",
      transportId: "file_page",
      revision: null,
      bytes: 19,
      modifiedAt: "2026-10-24T15:00:00Z",
      mime: "text/html",
    },
  ];
  const small = Buffer.from("<h1>Atlas test</h1>");
  assert.equal(small.length, files[1].bytes);
  const manifest = {
    schema_version: 3,
    folder: { id: CORPUS_FOLDER, path: "/Lettre Maria" },
    complete: true,
    files,
  };
  const pack = zipEntries([
    [
      "manifest.json",
      Buffer.from(
        JSON.stringify({
          files: [
            {
              libraryId: files[1].libraryId,
              metadataAfter: files[1],
              sha256: sha(small),
            },
          ],
        }),
      ).toString("base64"),
    ],
    ["files/libfile_page", small.toString("base64")],
  ]);
  const outboundService = async (request) => {
    assert.equal(request.headers.get("authorization"), null);
    assert.equal(request.headers.get("cookie"), null);
    if (request.url.endsWith("/manifest")) return Response.json(manifest);
    if (request.url.endsWith("/big")) return new Response(big);
    if (request.url.endsWith("/pack")) return new Response(pack);
    if (request.url.endsWith("/short")) return new Response("short");
    if (request.url.endsWith("/redirect"))
      return new Response(null, {
        status: 302,
        headers: { location: "https://other.test" },
      });
    return new Response(null, { status: 404 });
  };
  let { mf, admin, reader } = createCloud({ persistence, outboundService });
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const stubOf = async () => {
    const ns = await mf.getDurableObjectNamespace("ARCHIVE");
    return ns.get(ns.idFromName("lettre-maria"));
  };
  let stub = await stubOf();
  const start = await stub.corpusOperation("begin", {
    url: "https://files.example.test/manifest",
  });
  assert.ok(start.run, start.error);
  const runId = start.run.id;
  const args = {
    runId,
    libraryId: files[0].libraryId,
    url: "https://files.example.test/big",
    metadataAfter: files[0],
    sha256: sha(big),
  };
  assert.equal(
    (await stub.corpusOperation("file", { ...args, sha256: "0".repeat(64) }))
      .error,
    "FILE_INTEGRITY_CHECK_FAILED",
  );
  assert.equal(
    (
      await stub.corpusOperation("file", {
        ...args,
        url: "https://files.example.test/short",
      })
    ).error,
    "FILE_INTEGRITY_CHECK_FAILED",
  );
  assert.equal(
    (
      await stub.corpusOperation("file", {
        ...args,
        url: "https://files.example.test/redirect",
      })
    ).error,
    "FILE_DOWNLOAD_FAILED",
  );
  assert.equal(
    (
      await stub.corpusOperation("file", {
        ...args,
        url: "http://127.0.0.1/private",
      })
    ).error,
    "INVALID_FILE_URL",
  );
  assert.equal((await stub.corpusOperation("file", args)).received, true);
  assert.equal(
    (
      await stub.corpusOperation("commit", {
        runId,
        url: "https://files.example.test/manifest",
      })
    ).error,
    "CORPUS_INCOMPLETE",
  );
  await mf.dispose();
  mf = createCloud({ persistence, outboundService, admin, reader }).mf;
  stub = await stubOf();
  assert.equal(
    (await stub.corpusOperation("status", { runId })).counts.received,
    1,
  );
  assert.equal(
    (
      await stub.corpusOperation("pack", {
        runId,
        url: "https://files.example.test/pack",
      })
    ).received,
    1,
  );
  const receipt = await stub.corpusOperation("commit", {
    runId,
    url: "https://files.example.test/manifest",
  });
  assert.equal(receipt.changed, 2);
  assert.equal(
    (
      await stub.corpusOperation("commit", {
        runId,
        url: "https://files.example.test/manifest",
      })
    ).replayed,
    true,
  );
  const publication = await mf.dispatchFetch(
    "http://localhost/api/admin/publish",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${admin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ corpusRunId: runId }),
    },
  );
  assert.equal(publication.status, 200);
  assert.equal((await publication.json()).corpusPublication.runId, runId);
  const publicationFeed = await (
    await mf.dispatchFetch("http://localhost/api/publication-catalog", {
      headers: { authorization: `Bearer ${admin}` },
    })
  ).json();
  assert.equal(publicationFeed.items[0].id, runId);
  assert.equal(publicationFeed.items[0].files, 2);
  assert.equal(publicationFeed.items[0].added, 2);
  const publicationDetails = await (
    await mf.dispatchFetch(
      `http://localhost/api/publication-catalog/${runId}`,
      { headers: { authorization: `Bearer ${admin}` } },
    )
  ).json();
  assert.equal(publicationDetails.items.length, 2);
  assert.equal(publicationDetails.total, 2);
  assert.equal(
    (await stub.corpusOperation("status", { runId })).published,
    runId,
  );
  const response = await mf.dispatchFetch(
    "http://localhost/api/corpus/file?path=Sources/large.bin&mode=download",
    { headers: { authorization: `Bearer ${admin}` } },
  );
  assert.equal(response.status, 200);
  assert.equal(sha(Buffer.from(await response.arrayBuffer())), sha(big));
  const html = await mf.dispatchFetch(
    "http://localhost/api/corpus/file?path=atlas.html&mode=html",
    {
      headers: {
        authorization: `Bearer ${admin}`,
        "Sec-Fetch-Dest": "iframe",
        "Sec-Fetch-Site": "same-origin",
      },
    },
  );
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Atlas test/);
  assert.equal(
    (await mf.dispatchFetch("http://localhost/api/corpus")).status,
    401,
  );
});

test("SQLite retention frees real database pages, preserves current content and reports retired history", async (t) => {
  let revision = 1;
  const contents = [
    Buffer.alloc(1024 * 1024, 1),
    Buffer.alloc(256 * 1024, 2),
    Buffer.alloc(128 * 1024, 3),
  ];
  const metadata = () => ({
    libraryId: "libfile_retention",
    path: "source.bin",
    transportId: `file_${revision}`,
    revision: String(revision),
    bytes: contents[revision - 1].length,
    modifiedAt: `2026-10-24T15:00:0${revision}Z`,
    mime: null,
  });
  const manifest = () => ({
    schema_version: 3,
    folder: { id: CORPUS_FOLDER, path: "/Lettre Maria" },
    complete: true,
    files: [metadata()],
  });
  const { mf, admin } = createCloud({
    outboundService: async (req) =>
      req.url.endsWith("/manifest")
        ? Response.json(manifest())
        : new Response(contents[revision - 1]),
  });
  t.after(() => mf.dispose());
  const ns = await mf.getDurableObjectNamespace("ARCHIVE");
  const stub = ns.get(ns.idFromName("lettre-maria"));
  const sql = await mf.unsafeGetDurableObjectStorage(
    "lettre-maria",
    "MariaArchive",
    { name: "lettre-maria" },
  );
  const save = async () => {
    const start = await stub.corpusOperation("begin", {
      url: "https://files.example.test/manifest",
    });
    assert.ok(start.run, start.error);
    const runId = start.run.id;
    const args = {
      runId,
      libraryId: metadata().libraryId,
      metadataAfter: metadata(),
      sha256: sha(contents[revision - 1]),
      url: "https://files.example.test/content",
    };
    let upload = await stub.corpusOperation("file", args);
    if (upload.error === "CORPUS_RETENTION_RETRY_REQUIRED") {
      await waitForStorage(
        stub,
        (storage) => storage.cleanup.state !== "running",
      );
      upload = await stub.corpusOperation("file", args);
    }
    assert.equal(upload.received, true, upload.error);
    const committed = await stub.corpusOperation("commit", {
      runId,
      url: "https://files.example.test/manifest",
    });
    assert.equal(committed.changed, 1);
    await sql.exec(
      "UPDATE corpus_runs SET release_at='2000-01-01T00:00:00Z' WHERE id=?",
      runId,
    );
    await stub.publishDue();
    return runId;
  };
  const oldest = await save();
  revision++;
  await save();
  const before = (await stub.corpusOperation("status", {})).storage;
  assert.equal(before.fileBytes, contents[0].length + contents[1].length);
  assert.equal(before.lastPrune, null);
  // Model a valid in-progress reservation without allocating gigabytes in CI.
  await sql.exec(
    "INSERT INTO corpus_blob_uploads VALUES (?,?)",
    "concurrent-upload",
    CORPUS_STORAGE_BUDGET - before.fileBytes,
  );
  revision++;
  await save();
  const after = (await stub.corpusOperation("status", {})).storage;
  assert.equal(after.lastPrune.contents, 1);
  assert.equal(after.lastPrune.bytes, contents[0].length);
  assert.ok(
    after.databaseBytes < before.databaseBytes - 512 * 1024,
    "SQLite must reclaim deleted pages, not merely lower the logical count",
  );
  assert.ok(after.fileBytes <= CORPUS_STORAGE_BUDGET);
  const options = { headers: { authorization: `Bearer ${admin}` } };
  const gone = await mf.dispatchFetch(
    `http://localhost/api/corpus/file?path=source.bin&snapshot=${oldest}`,
    options,
  );
  assert.equal(gone.status, 410);
  assert.equal((await gone.json()).code, "CORPUS_VERSION_PRUNED");
  const info = await (
    await mf.dispatchFetch(
      "http://localhost/api/corpus/file?path=source.bin",
      options,
    )
  ).json();
  assert.deepEqual(
    info.history.map((h) => h.version),
    [3, 2],
  );
  const current = await mf.dispatchFetch(
    "http://localhost/api/corpus/file?path=source.bin&mode=download",
    options,
  );
  assert.equal(current.status, 200);
  assert.equal(sha(Buffer.from(await current.arrayBuffer())), sha(contents[2]));
});

test("worker alarms resume retention for a 160 MiB transfer without spending the upload retries", async (t) => {
  const mib = 1024 ** 2;
  const manifestUrl = "https://files.example.test/manifest";
  const metadata = (id, bytes, revision = 1) => ({
    libraryId: `libfile_${id}`,
    path: `${id}.bin`,
    transportId: `file_${id}_${revision}`,
    revision: String(revision),
    bytes,
    modifiedAt: `2026-10-24T15:00:0${revision}Z`,
    mime: null,
  });
  const historical = Array.from({ length: 160 }, (_, i) =>
    metadata(`archive${i}`, mib),
  );
  const stable = "stable";
  const previous = "avant";
  const updated = "après";
  const updatedFile = metadata("note", Buffer.byteLength(updated), 2);
  const largeFile = metadata("large", 160 * mib);
  const fillerBytes =
    CORPUS_STORAGE_BUDGET - 176 * mib - stable.length - previous.length;
  const padding = Array.from({ length: 12 }, (_, i) =>
    metadata(
      `padding${i}`,
      i === 11 ? fillerBytes - 11 * 256 * mib : 256 * mib,
    ),
  );
  const currentFiles = historical.map((_, i) =>
    metadata(`archive${i}`, stable.length, 2),
  );
  const manifest = {
    schema_version: 3,
    folder: { id: CORPUS_FOLDER, path: "/Lettre Maria" },
    complete: true,
    files: [...currentFiles, ...padding, largeFile, updatedFile],
  };
  const chunk = Buffer.alloc(mib, 7);
  const largeDigest = createHash("sha256");
  for (let i = 0; i < 160; i++) largeDigest.update(chunk);
  const largeHash = largeDigest.digest("hex");
  let downloads = 0;
  const outboundService = async (req) => {
    if (req.url === manifestUrl) return Response.json(manifest);
    if (req.url.endsWith("/note")) return new Response(updated);
    downloads++;
    let chunks = 160;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (chunks--) controller.enqueue(chunk);
          else controller.close();
        },
      }),
    );
  };
  const persistence = await mkdtemp(join(tmpdir(), "maria-corpus-cleanup-"));
  const { mf: initialRuntime, admin } = createCloud({
    persistence,
    outboundService,
  });
  let mf = initialRuntime;
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const getStub = async () => {
    const namespace = await mf.getDurableObjectNamespace("ARCHIVE");
    return namespace.get(namespace.idFromName("lettre-maria"));
  };
  let stub = await getStub();
  await stub.corpusOperation("status", {});
  const instance = { name: "lettre-maria" };
  const sql = await mf.unsafeGetDurableObjectStorage(
    "lettre-maria",
    "MariaArchive",
    instance,
  );
  // Model the logical bytes of already verified history and protected padding.
  // The new 160 MiB file is streamed, hashed and written by the real transfer path.
  await sql.exec(`INSERT INTO corpus_runs (id,manifest_hash,state,created_at)
    VALUES ('historical','first','published','2026-10-23T20:00:00Z'),
           ('visible','second','published','2026-10-24T20:00:00Z');
    INSERT INTO settings VALUES ('corpusHead','visible'),('corpusPublished','visible');`);
  const priorFiles = historical.map((f) => [f, sha(f.libraryId)]);
  const paddingFiles = padding.map((f) => [f, sha(f.libraryId)]);
  const current = [
    ...currentFiles.map((f) => [f, sha(stable)]),
    ...paddingFiles,
    [metadata("note", previous.length), sha(previous)],
  ];
  const originals = [
    ...priorFiles,
    ...paddingFiles,
    [currentFiles[0], sha(stable)],
    current.at(-1),
  ];
  await sql.exec(
    `INSERT INTO corpus_blobs
    SELECT 'sha256/'||json_extract(value,'$[1]'),json_extract(value,'$[1]'),json_extract(value,'$[0].bytes')
    FROM json_each(?)`,
    JSON.stringify(originals),
  );
  for (const [run, files] of [
    ["historical", priorFiles],
    ["visible", current],
  ]) {
    const rows = files.map(([f, hash]) => [
      f.libraryId,
      f.path,
      JSON.stringify(f),
      sha(JSON.stringify(f)),
      hash,
      Number(f.revision),
    ]);
    await sql.exec(
      `INSERT INTO corpus_entries
      SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
      json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]')
      FROM json_each(?)`,
      run,
      JSON.stringify(rows),
    );
  }
  await sql.exec(
    "INSERT INTO corpus_blob_chunks VALUES (?,0,CAST(? AS BLOB))",
    sha(previous),
    previous,
  );
  const headers = { authorization: `Bearer ${admin}` };
  const adminStorage = async () =>
    (
      await (
        await mf.dispatchFetch("http://localhost/api/admin/status", { headers })
      ).json()
    ).corpusStorage;
  const status = await adminStorage();
  assert.equal(status.freeBytes, 16 * mib);
  assert.equal(status.recoverableBytes, 160 * mib);
  const begun = await stub.corpusOperation("begin", { url: manifestUrl });
  assert.ok(begun.run, begun.error);
  assert.equal(begun.storage.cleanup.state, "running");
  const runId = begun.run.id;
  const large = {
    runId,
    libraryId: largeFile.libraryId,
    url: "https://files.example.test/large",
    metadataAfter: largeFile,
    sha256: largeHash,
  };
  assert.equal(
    (await stub.corpusOperation("file", large)).error,
    "CORPUS_RETENTION_RETRY_REQUIRED",
  );
  assert.equal(downloads, 0);
  const first = await waitForStorage(
    stub,
    (storage) => storage.totalPruned.contents > 0,
  );
  assert.equal(first.lastPrune.contents, 32);
  assert.equal(first.cleanup.state, "running");
  await mf.dispose();
  mf = createCloud({ persistence, outboundService, admin }).mf;
  stub = await getStub();
  const cleaned = await waitForStorage(
    stub,
    (storage) => storage.cleanup.state !== "running",
  );
  assert.deepEqual(cleaned.totalPruned, { contents: 160, bytes: 160 * mib });
  assert.equal(cleaned.lastPrune.contents, 32);
  const after = await adminStorage();
  assert.equal(after.recoverableBytes, 0);
  assert.equal(after.cleanup.deficitBytes, 0);
  assert.ok(after.cleanup.targetDeficitBytes > 0);
  assert.equal(cleaned.freeBytes, 176 * mib);
  const received = await stub.corpusOperation("file", large);
  assert.equal(received.received, true, received.error);
  assert.equal(downloads, 1);
  assert.equal(
    (await stub.corpusOperation("commit", { runId, url: manifestUrl })).error,
    "CORPUS_INCOMPLETE",
  );
  assert.equal(
    (await stub.corpusOperation("status", { runId })).published,
    "visible",
  );
  const visible = await mf.dispatchFetch(
    "http://localhost/api/corpus/file?path=note.bin&mode=download",
    { headers },
  );
  assert.equal(await visible.text(), previous);
  const small = await stub.corpusOperation("file", {
    runId,
    libraryId: updatedFile.libraryId,
    url: "https://files.example.test/note",
    metadataAfter: updatedFile,
    sha256: sha(updated),
  });
  assert.equal(small.received, true, small.error);
  assert.equal(
    (await stub.corpusOperation("commit", { runId, url: manifestUrl })).changed,
    2,
  );
});
