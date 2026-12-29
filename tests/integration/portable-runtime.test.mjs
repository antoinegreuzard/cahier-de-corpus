import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { zipEntries } from "../helpers/library-bundle.mjs";
import { hostedSourceFixtures } from "../helpers/portable-source-fixtures.mjs";
import { configuredCorpusSource } from "../../server/corpus-sources/index.ts";
import { oneDriveSource } from "../../server/corpus-sources/onedrive.ts";
import { s3Source } from "../../server/corpus-sources/s3.ts";
import { CorpusSourceError } from "../../server/corpus-sources/source.ts";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { privateFileBlobs } from "../../server/portable/node.ts";
import {
  cachePortableInitialization,
  createPortableRuntime,
} from "../../server/portable/runtime.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";
import { portableStreams } from "../../server/portable/streams.ts";

const origin = "https://cahier.example.test";
const adminToken = "a".repeat(32);
const readerToken = "b".repeat(32);
const ingestToken = "c".repeat(32);
const at = new Date("2030-07-01T18:12:00Z");
const fixture = {
  id: "file-1",
  path: "dossier/récit.md",
  revision: "v1",
  bytes: null,
  modifiedAt: "2030-07-01T10:00:00.000Z",
  mime: "text/markdown",
};
const bytes = Buffer.from("Été, récit, avènement.");
const read = (runtime, path, init) =>
  runtime.fetch(new Request(origin + path, init));
const body = (value) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify(value),
});
function database(engine, url, path) {
  if (engine === "sqlite") return openLocalSqlite(path);
  const db = openPortableDatabase({
    driver: engine,
    url,
    authToken: process.env.CAHIER_TEST_LIBSQL_AUTH_TOKEN || "local-test-token",
  });
  const suffix = randomBytes(8).toString("hex");
  const tables = new Set();
  const scope = (sql) =>
    sql.replace(/\bcahier_\w+\b/g, (name) => {
      const table = `${name}_${suffix}`;
      if (sql.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `))
        tables.add(table);
      return table;
    });
  const statements = (connection) => ({
    query: (sql, args) => connection.query(scope(sql), args),
    execute: (sql, args) => connection.execute(scope(sql), args),
  });
  return {
    ...statements(db),
    dialect: db.dialect,
    transaction: (run) => db.transaction((tx) => run(statements(tx))),
    async close() {
      try {
        for (const table of tables)
          await db.execute(`DROP TABLE IF EXISTS ${table}`);
      } finally {
        await db.close();
      }
    },
  };
}

async function login(runtime, token) {
  const response = await read(runtime, "/api/session", body({ token }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  return cookie.split(";")[0];
}

async function finish(runtime, now = at, steps = 10) {
  let more;
  for (let count = 0; count < steps; count++) {
    more = await runtime.tick(now);
    if (!more) return;
  }
  assert.fail("La réception n’a pas atteint une étape terminale.");
}

test("portable startup is shared and can recover after a failure", async () => {
  const initialize = cachePortableInitialization();
  const initialAttempt = Promise.withResolvers();
  const first = initialize(() => initialAttempt.promise);
  assert.equal(
    first,
    initialize(() => assert.fail("duplicate startup")),
  );
  const failed = assert.rejects(first, /startup unavailable/);
  initialAttempt.reject(new Error("startup unavailable"));
  await failed;

  const secondAttempt = Promise.withResolvers();
  const retry = initialize(() => secondAttempt.promise);
  assert.equal(
    retry,
    initialize(() => assert.fail("duplicate retry")),
  );
  secondAttempt.resolve();
  await retry;
  assert.equal(
    retry,
    initialize(() => assert.fail("duplicate warm startup")),
  );
});

const databases = [
  ["sqlite", null],
  ["postgres", process.env.CAHIER_TEST_RUNTIME_POSTGRES_URL],
  ["mariadb", process.env.CAHIER_TEST_RUNTIME_MARIADB_URL],
  ["libsql", process.env.CAHIER_TEST_RUNTIME_LIBSQL_URL],
];

for (const [engine, url] of databases) {
  for (const [kind, fixtureEnv] of hostedSourceFixtures) {
    test(
      `configured ${kind} source with ${engine} exposes private runtime status`,
      { skip: engine !== "sqlite" && !url },
      async (t) => {
        const root = await mkdtemp(join(tmpdir(), `cahier-source-${engine}-`));
        const db = database(engine, url, join(root, "runtime.sqlite"));
        t.after(async () => {
          try {
            await db.close();
          } finally {
            await rm(root, { force: true, recursive: true });
          }
        });
        const env = { ...fixtureEnv, CORPUS_SOURCE_DIR: root };
        for (const name of [
          "CORPUS_GOOGLE_CREDENTIALS",
          "CORPUS_ONEDRIVE_CLIENT_SECRET",
          "CORPUS_ONEDRIVE_REFRESH_TOKEN",
        ]) {
          if (!env[name]) continue;
          env[`${name}_FILE`] = join(root, name);
          await writeFile(env[`${name}_FILE`], env[name], { mode: 0o600 });
          delete env[name];
        }
        const source = configuredCorpusSource(env);
        assert.equal(source.kind, kind);
        const runtime = await createPortableRuntime({
          db,
          blobs: privateFileBlobs(join(root, "blobs")),
          source,
          publicOrigin: origin,
          clock: () => at,
          adminToken,
          readerToken,
        });
        const [binding] = await db.query(
          "SELECT value FROM cahier_config WHERE name=?",
          ["source"],
        );
        assert.equal(
          binding.value,
          createHash("sha256")
            .update(JSON.stringify([kind, source.identity]))
            .digest("hex"),
        );
        const health = await read(runtime, "/api/health");
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { ok: true });
        const status = (cookie) =>
          read(runtime, "/api/admin/status", cookie && { headers: { cookie } });
        assert.equal((await status()).status, 401);
        assert.equal(
          (await status(await login(runtime, readerToken))).status,
          401,
        );
        const response = await status(await login(runtime, adminToken));
        assert.equal(response.status, 200);
        assert.equal(
          response.headers.get("cache-control"),
          "private, no-store",
        );
        const { corpusAvailable, corpusSyncAvailable, corpusPending } =
          await response.json();
        assert.equal(corpusAvailable, true);
        assert.equal(corpusSyncAvailable, true);
        assert.equal(corpusPending, null);
      },
    );
  }

  test(
    `portable ${engine} publishes, searches, serves exact ranges and resumes with private sessions`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), `cahier-runtime-${engine}-`));
      const db = database(engine, url, join(root, "runtime.sqlite"));
      t.after(async () => {
        await db.close();
        await rm(root, { force: true, recursive: true });
      });
      let sourceFile = fixture;
      let sourceBytes = bytes;
      let now = at;
      const setup = {
        db,
        blobs: privateFileBlobs(join(root, "blobs")),
        publicOrigin: origin,
        clock: () => now,
        adminToken,
        readerToken,
        source: {
          kind: "google-drive",
          identity: `test-runtime-${engine}`,
          async inventory() {
            return [sourceFile];
          },
          async open() {
            return new Response(sourceBytes).body;
          },
        },
      };
      const runtime = await createPortableRuntime(setup);
      assert.equal((await read(runtime, "/api/corpus")).status, 401);
      assert.equal((await read(runtime, "/api/health")).status, 200);
      const admin = await login(runtime, adminToken);
      const viewer = await login(runtime, readerToken);
      const denied = await read(runtime, "/api/admin/corpus-sync", {
        method: "POST",
        headers: { cookie: viewer, origin },
      });
      assert.equal(denied.status, 401);
      assert.equal(
        (
          await read(runtime, "/api/admin/corpus-sync", {
            method: "POST",
            headers: { cookie: admin, origin: "https://other.invalid" },
          })
        ).status,
        403,
      );
      const requested = await read(runtime, "/api/admin/corpus-sync", {
        method: "POST",
        headers: { cookie: admin, origin },
      });
      assert.equal(requested.status, 202);
      await finish(runtime);
      const index = await read(runtime, "/api/search-index", {
        headers: { cookie: viewer },
      });
      assert.equal(index.status, 200);
      const indexStatus = await index.json();
      assert.equal(indexStatus.mode, "ingest");
      assert.deepEqual(Object.keys(indexStatus.limits), ["fileBytes"]);
      const result = await read(runtime, "/api/corpus?scope=content&q=ete", {
        headers: { cookie: viewer },
      });
      assert.equal(result.status, 200);
      const { snapshot, files } = await result.json();
      assert.ok(snapshot);
      assert.equal(files[0].version, 1);
      assert.equal(
        files[0].sha256,
        createHash("sha256").update(bytes).digest("hex"),
      );
      assert.match(result.headers.get("cache-control"), /no-store/);
      const restarted = await createPortableRuntime(setup);
      const download = await read(
        restarted,
        `/api/corpus/file?path=${encodeURIComponent(fixture.path)}&mode=download&snapshot=${snapshot}`,
        { headers: { cookie: viewer, range: "bytes=0-4" } },
      );
      assert.equal(download.status, 206);
      assert.deepEqual(
        Buffer.from(await download.arrayBuffer()),
        bytes.subarray(0, 5),
      );
      assert.equal(
        download.headers.get("content-range"),
        `bytes 0-4/${bytes.length}`,
      );
      assert.equal(
        (
          await read(
            restarted,
            `/api/corpus/file?path=${encodeURIComponent(fixture.path)}&mode=download`,
            { headers: { cookie: viewer, range: "bytes=99-100" } },
          )
        ).status,
        416,
      );
      const granted = await read(restarted, "/api/admin/readers", {
        ...body({ kind: "key", label: "Lecteur fictif" }),
        headers: { ...body(null).headers, cookie: admin },
      });
      assert.equal(granted.status, 201);
      const grant = await granted.json();
      const delegated = await login(restarted, grant.key);
      assert.equal(
        (
          await read(restarted, `/api/admin/readers/${grant.grant.id}`, {
            method: "DELETE",
            headers: { cookie: admin, origin },
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await read(restarted, "/api/corpus", {
            headers: { cookie: delegated },
          })
        ).status,
        401,
      );
      await read(restarted, "/api/admin/corpus-sync", {
        method: "POST",
        headers: { cookie: admin, origin },
      });
      await finish(restarted);
      const replay = await read(restarted, "/api/corpus?prefix=dossier/", {
        headers: { cookie: viewer },
      });
      assert.equal((await replay.json()).snapshot, snapshot);

      const historicalTarget = new URLSearchParams({
        path: fixture.path,
        snapshot,
        fragment: "édition",
      });
      const historicalFolder = new URLSearchParams({
        path: "dossier/",
        snapshot,
      });
      sourceFile = { ...fixture, revision: "v2" };
      sourceBytes = Buffer.from(
        [
          `[Ancienne édition](/corpus?${historicalTarget})`,
          `[Ancien dossier](/corpus?${historicalFolder})`,
          "[Racine](../) [Autre casse](../Dossier/)",
        ].join("\n"),
      );
      now = new Date(at.getTime() + 1000);
      const changed = await read(restarted, "/api/admin/corpus-sync", {
        method: "POST",
        headers: { cookie: admin, origin },
      });
      assert.equal(changed.status, 202);
      await finish(restarted, now);
      const relationQuery = new URLSearchParams({ path: fixture.path });
      const relations = await read(
        restarted,
        `/api/corpus/relations?${relationQuery}`,
        { headers: { cookie: viewer } },
      );
      assert.equal(relations.status, 200);
      const current = await relations.json();
      assert.notEqual(current.snapshot, snapshot);
      const historicalLink = current.outgoing.find(
        ({ path }) => path === fixture.path,
      );
      assert.deepEqual(
        [
          historicalLink.snapshot,
          historicalLink.fragment,
          historicalLink.state,
        ],
        [snapshot, "édition", "available"],
      );
      for (const [path, state] of [
        ["dossier/", "available"],
        ["", "available"],
        ["Dossier/", "missing"],
      ])
        assert.equal(
          current.outgoing.find((target) => target.path === path).state,
          state,
          path,
        );
      assert.equal(
        current.outgoing.find(({ path }) => path === "dossier/").snapshot,
        snapshot,
      );
      const journal = await read(restarted, "/api/publication-catalog", {
        headers: { cookie: viewer },
      });
      assert.equal(journal.status, 200);
      assert.equal((await journal.json()).total, 2);
      const release = await read(
        restarted,
        `/api/publication-catalog/${current.snapshot}`,
        { headers: { cookie: viewer } },
      );
      assert.equal(release.status, 200);
      assert.deepEqual(
        (await release.json()).items.map(({ path, kind }) => [path, kind]),
        [[fixture.path, "updated"]],
      );
    },
  );
  test(
    `portable ${engine} accepts one of several simultaneous exports`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), `cahier-exports-${engine}-`));
      const db = database(engine, url, join(root, "exports.sqlite"));
      t.after(async () => {
        await db.close();
        await rm(root, { force: true, recursive: true });
      });
      const start = () =>
        createPortableRuntime({
          db,
          blobs: privateFileBlobs(join(root, "blobs")),
          publicOrigin: origin,
          adminToken,
          readerToken,
          ingestToken,
          source: { kind: "collector", identity: `exports-${engine}` },
        });
      const instances = [await start(), await start()];
      const cookie = await login(instances[0], readerToken);
      const ask = () =>
        Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            read(instances[index % 2], "/api/export", { headers: { cookie } }),
          ),
        );
      for (let round = 0; round < 2; round++) {
        const responses = await ask();
        assert.deepEqual(responses.map(({ status }) => status).sort(), [
          200,
          ...Array(11).fill(429),
        ]);
        const accepted = responses.find(({ status }) => status === 200);
        // Ends normally, then by an interruption.
        if (round) await accepted.body.cancel();
        else assert.deepEqual((await accepted.json()).documents, []);
        assert.deepEqual(await db.query("SELECT id FROM cahier_streams"), []);
      }
    },
  );
  test(
    `portable ${engine} reserves slots while others are freed`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), `cahier-slots-${engine}-`));
      const db = database(engine, url, join(root, "slots.sqlite"));
      t.after(async () => {
        await db.close();
        await rm(root, { force: true, recursive: true });
      });
      await initializePortableSchema(db);
      const streams = portableStreams(db);
      let open = 0;
      const download = async (bucket) => {
        const body = await streams.limit(
          { bucket, slots: 6, wait: true, message: bucket, retryAfter: 1 },
          async () => new Blob([bucket]).stream(),
        );
        open++;
        assert.equal(await new Response(body).text(), bucket);
      };
      await Promise.all(
        Array.from({ length: 120 }, (_, index) =>
          download(`file:${index % 4}`),
        ),
      );
      assert.equal(open, 120);
      assert.deepEqual(await db.query("SELECT id FROM cahier_streams"), []);
    },
  );
  test(
    `portable ${engine} preserves an original of 256 MiB in a streamed round trip`,
    {
      skip:
        process.env.CAHIER_TEST_PORTABLE_LARGE !== "1" ||
        (engine !== "sqlite" && !url),
    },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), `cahier-large-${engine}-`));
      const db = database(engine, url, join(root, "large.sqlite"));
      t.after(async () => {
        await db.close();
        await rm(root, { force: true, recursive: true });
      });
      const chunk = new Uint8Array(1024 * 1024).fill(43);
      const file = {
        ...fixture,
        path: "original.bin",
        mime: "application/octet-stream",
        bytes: 256 * chunk.length,
      };
      const target = createHash("sha256");
      for (let count = 0; count < 256; count++) target.update(chunk);
      const runtime = await createPortableRuntime({
        db,
        blobs: privateFileBlobs(join(root, "blobs")),
        publicOrigin: origin,
        clock: () => at,
        adminToken,
        readerToken,
        source: {
          kind: "directory",
          identity: `large-${engine}`,
          async inventory() {
            return [file];
          },
          async open() {
            let remaining = 256;
            return new ReadableStream({
              pull(controller) {
                if (remaining-- === 0) controller.close();
                else controller.enqueue(chunk);
              },
            });
          },
        },
      });
      const cookie = await login(runtime, adminToken);
      assert.equal(
        (
          await read(runtime, "/api/admin/corpus-sync", {
            method: "POST",
            headers: { cookie, origin },
          })
        ).status,
        202,
      );
      await finish(runtime);
      const download = await read(
        runtime,
        "/api/corpus/file?path=original.bin&mode=download",
        { headers: { cookie } },
      );
      assert.equal(download.status, 200);
      assert.equal(Number(download.headers.get("content-length")), file.bytes);
      const actual = createHash("sha256");
      for await (const part of download.body) actual.update(part);
      assert.equal(actual.digest("hex"), target.digest("hex"));
    },
  );
}

test("the authorized collector resumes identical chunks and publishes exact originals", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-collector-"));
  const db = openLocalSqlite(join(root, "runtime.sqlite"));
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  const options = {
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    publicOrigin: origin,
    clock: () => at,
    adminToken,
    readerToken,
    ingestToken,
    source: { kind: "directory", identity: "collector-test" },
  };
  await assert.rejects(
    createPortableRuntime({ ...options, storageLimit: "0" }),
    /CAHIER_CORPUS_STORAGE_LIMIT_INVALID/,
  );
  const budget = 2 * bytes.length;
  let wakes = 0;
  const runtime = await createPortableRuntime({
    ...options,
    storageLimit: String(budget),
    wakeJob: async () => {
      wakes++;
    },
  });
  const files = [{ ...fixture, bytes: bytes.length }];
  const post = (path, value) =>
    read(runtime, `/api/corpus-ingest/${path}`, {
      ...body(value),
      headers: {
        ...body(null).headers,
        authorization: `Bearer ${ingestToken}`,
      },
    });
  const tooLarge = Buffer.alloc(budget + 1);
  const oversized = await (
    await post("begin", { files: [{ ...fixture, bytes: tooLarge.length }] })
  ).json();
  const uploadPart = (run, file, content) =>
    read(
      runtime,
      `/api/corpus-ingest/part?run=${run}&file=${file}&part=0&sha256=${createHash("sha256").update(content).digest("hex")}`,
      {
        method: "PUT",
        headers: { authorization: `Bearer ${ingestToken}` },
        body: content,
      },
    );
  const refused = await uploadPart(
    oversized.runId,
    oversized.missing[0].fileId,
    tooLarge,
  );
  assert.equal(refused.status, 507);
  assert.deepEqual(await refused.json(), {
    error: "CORPUS_STORAGE_BUDGET_REACHED",
  });
  const { runId, missing } = await (
    await read(runtime, "/api/corpus-ingest/begin", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
        authorization: `Bearer ${ingestToken}`,
      },
      body: gzipSync(JSON.stringify({ files })),
    })
  ).json();
  assert.equal((await post("finish", { runId, files })).status, 400);
  const file = missing[0].fileId;
  const send = () => uploadPart(runId, file, bytes);
  assert.deepEqual(await (await send()).json(), { nextPart: 1 });
  assert.deepEqual(await (await send()).json(), { nextPart: 1 });
  const rejected = await post("finish", {
    runId,
    files: [{ ...files[0], path: "changed.md" }],
  });
  assert.equal(rejected.status, 400);
  assert.equal((await post("finish", { runId, files })).status, 202);
  assert.equal(wakes, 3);
  await finish(runtime);
  const admin = await login(runtime, adminToken);
  const { corpusStorage } = await (
    await read(runtime, "/api/admin/status", { headers: { cookie: admin } })
  ).json();
  assert.equal(corpusStorage.fileLimit, budget);
  assert.equal(corpusStorage.storedBytes, bytes.length);
  assert.equal(corpusStorage.reservedBytes, 0);
  const fileResponse = await read(
    runtime,
    `/api/corpus/file?path=${encodeURIComponent(fixture.path)}&mode=download`,
    { headers: { cookie: admin } },
  );
  assert.deepEqual(Buffer.from(await fileResponse.arrayBuffer()), bytes);
});

test("the portable API preserves administration, private pages and manual notes workflows", async (t) => {
  const catalogFile = { ...fixture, path: "dossier/rapports/récit.md" };
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-admin-"));
  const db = openLocalSqlite(join(root, "runtime.sqlite"));
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  let wakes = 0;
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    publicOrigin: origin,
    clock: () => at,
    adminToken,
    readerToken,
    wakeJob: async () => {
      wakes++;
    },
    source: {
      kind: "directory",
      identity: "portable-ui-test",
      async inventory() {
        return [catalogFile];
      },
      async open() {
        return new Response(bytes).body;
      },
    },
  });
  const admin = await login(runtime, adminToken);
  const reader = await login(runtime, readerToken);
  const adminGet = (path) =>
    read(runtime, path, { headers: { cookie: admin } });
  const asReader = (path) =>
    read(runtime, path, { headers: { cookie: reader } });
  const post = (path, value) =>
    read(runtime, path, {
      ...body(value),
      headers: { ...body(null).headers, cookie: admin },
    });
  assert.deepEqual(await (await read(runtime, "/api/access")).json(), {
    private: true,
    allowed: false,
    role: null,
    providers: [],
    uploadLimits: {
      fileBytes: 2 * 1024 * 1024,
      archiveBytes: 3 * 1024 * 1024,
      totalBytes: 24 * 1024 * 1024,
    },
  });
  assert.equal((await read(runtime, "/feed.xml")).status, 410);
  assert.equal(
    (await read(runtime, "/api/health", { method: "HEAD" })).status,
    200,
  );
  assert.equal((await post("/api/admin/unrecognized", {})).status, 404);
  assert.equal((await adminGet("/api/unknown")).status, 404);
  assert.equal((await adminGet("/api/page-data?view=unknown")).status, 400);
  assert.deepEqual(
    (await (await read(runtime, "/api/page-data?view=home")).json()).seeds,
    {},
  );
  const page = await (
    await adminGet("/api/page-data?view=administration")
  ).json();
  assert.equal(page.access.role, "admin");
  assert.equal(page.seeds["/api/admin/status"].data.corpusSyncAvailable, true);
  assert.equal(
    (await (await asReader("/api/admin/session")).json()).authenticated,
    false,
  );
  assert.equal((await adminGet("/api/admin/corpus-r2")).status, 200);
  assert.equal((await adminGet("/api/admin/corpus-sync")).status, 200);
  assert.equal(
    (await adminGet("/api/publication-catalog?offset=-1")).status,
    400,
  );
  assert.equal(
    (await post("/api/admin/publish", { corpusRunId: "bad" })).status,
    400,
  );
  assert.equal(
    (await post("/api/admin/home-documents", { ids: ["missing"] })).status,
    404,
  );

  const note = {
    sourceKey: "notes/origine.md",
    content: "# Résumé\nUne source.",
  };
  assert.equal(
    (await (await post("/api/admin/import", { documents: [note] })).json())
      .added,
    1,
  );
  assert.equal(
    (
      await (
        await post("/api/admin/import", {
          documents: [{ ...note, content: "# Résumé\nUne source revue." }],
        })
      ).json()
    ).updated,
    1,
  );
  const archivedPaths = [
    "z-note-archive.txt",
    "notes/fiche-2.txt",
    "notes/fiche-10.txt",
  ];
  const archive = zipEntries(
    archivedPaths.map((path) => [
      path,
      Buffer.from("En archive").toString("base64"),
    ]),
  );
  assert.equal(
    (
      await read(runtime, "/api/admin/import-zip", {
        method: "POST",
        body: archive,
        headers: { "content-type": "application/zip", origin, cookie: admin },
      })
    ).status,
    200,
  );
  const pending = await (await adminGet("/api/admin/status")).json();
  assert.equal(pending.pending, 5);
  assert.equal(pending.documents.length, 4);
  assert.deepEqual(await (await asReader("/api/documents")).json(), []);
  const { publication } = await (await post("/api/admin/publish", {})).json();
  assert.equal(publication.count, 5);
  const published = await (await adminGet("/api/admin/status")).json();
  assert.equal(published.pending, 0);
  assert.equal(published.documents.length, 4);
  const documentPage = async (filters) =>
    (await asReader(`/api/document-catalog?${filters}`)).json();
  for (const filters of ["limit=101", "offset=20001"]) {
    const response = await asReader(`/api/document-catalog?${filters}`);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "INVALID_PAGINATION");
  }
  for (const [offset, expected] of archivedPaths.entries()) {
    const page = await documentPage(`format=txt&limit=1&offset=${offset}`);
    assert.equal(page.corpus, false);
    assert.equal(page.total, 3);
    assert.deepEqual(
      page.documents.map(({ path }) => path),
      [expected],
    );
  }
  for (const sort of ["size", "recent"]) {
    const page = await documentPage(`format=txt&sort=${sort}`);
    assert.deepEqual(
      page.documents.map(({ path }) => path),
      [...archivedPaths.slice(1), archivedPaths[0]],
    );
  }
  const docs = await (await asReader("/api/document-catalog?q=résumé")).json();
  assert.equal(docs.total, 1);
  const doc = docs.documents[0];
  const metadata = await (
    await asReader(`/api/documents/${doc.id}?metadata=1`)
  ).json();
  assert.equal(metadata.body, "");
  assert.equal(
    (await asReader(`/api/documents/${doc.id}?version=0`)).status,
    400,
  );
  assert.equal(
    await (await asReader(`/api/documents/${doc.id}/download/1`)).text(),
    note.content,
  );
  assert.equal(
    (
      await (
        await asReader(`/api/publication-catalog/${publication.id}`)
      ).json()
    ).total,
    4,
  );
  assert.equal((await asReader("/api/publications")).status, 200);
  assert.equal(
    (await (await asReader("/api/export")).json()).documents.length,
    5,
  );
  assert.equal(
    (await (await post("/api/admin/home-documents", { ids: [doc.id] })).json())
      .selection[0].available,
    true,
  );
  assert.equal(
    (await (await asReader("/api/home-documents")).json()).documents[0].id,
    doc.id,
  );
  assert.equal(
    (await asReader(`/api/page-data?view=reader&id=${doc.id}`)).status,
    200,
  );
  assert.equal(
    (await post("/api/admin/search-index", { action: "step" })).status,
    200,
  );
  assert.equal((await asReader("/api/search-index")).status, 200);
  assert.equal((await post("/api/admin/corpus-sync", {})).status, 202);
  assert.equal(wakes, 1);
  await finish(runtime);
  const summary = await (await asReader("/api/overview")).json();
  assert.equal(summary.corpusFiles, 1);
  for (const [offset, expected] of [
    archivedPaths[0],
    catalogFile.path,
    archivedPaths[1],
  ].entries()) {
    const page = await documentPage(`limit=1&offset=${offset}`);
    assert.equal(page.total, 5);
    assert.deepEqual(
      page.documents.map(({ path }) => path),
      [expected],
    );
  }
  const corpusPage = await documentPage("format=md&limit=1");
  assert.equal(corpusPage.total, 2);
  assert.deepEqual(
    corpusPage.documents.map(({ path }) => path),
    [catalogFile.path],
  );
  assert.equal(corpusPage.documents[0].category, "sources");
  const categorized = await documentPage("folder=dossier%2F&category=sources");
  assert.deepEqual(
    categorized.documents.map(({ path }) => path),
    [catalogFile.path],
  );
  const otherCategory = await documentPage(
    "folder=dossier%2F&category=resultats",
  );
  assert.equal(otherCategory.total, 0);
  assert.ok(corpusPage.folders.includes("notes/"));
  assert.ok(corpusPage.formats.includes("txt"));
  const notePage = await documentPage("format=md&limit=1&offset=1");
  assert.equal(notePage.total, 2);
  assert.deepEqual(
    notePage.documents.map(({ path }) => path),
    [note.sourceKey],
  );
  for (const sort of ["size", "recent"]) {
    for (const [offset, expected] of [
      note.sourceKey,
      catalogFile.path,
    ].entries()) {
      const page = await documentPage(
        `format=md&sort=${sort}&limit=1&offset=${offset}`,
      );
      assert.equal(page.total, 2);
      assert.deepEqual(
        page.documents.map(({ path }) => path),
        [expected],
      );
    }
  }
  const snapshot = new URL(
    corpusPage.documents[0].href,
    origin,
  ).searchParams.get("snapshot");
  assert.ok(snapshot);
  const contentPage = await documentPage(
    new URLSearchParams({
      snapshot,
      scope: "content",
      q: "avènement",
    }),
  );
  assert.equal(contentPage.index.snapshot, snapshot);
  assert.equal(contentPage.capped, false);
  assert.equal(contentPage.total, 1);
  assert.match(contentPage.documents[0].excerpt, /Été, récit, avènement/);
  const noteFolder = await documentPage("folder=notes%2F&format=md");
  assert.equal(noteFolder.total, 1);
  assert.deepEqual(
    noteFolder.documents.map(({ path }) => path),
    [note.sourceKey],
  );
  const emptyFolder = await documentPage("folder=notes%2F&format=pdf");
  assert.equal(emptyFolder.total, 0);
  assert.deepEqual(emptyFolder.documents, []);
  const { items } = await (await asReader("/api/publication-catalog")).json();
  assert.equal(items.length, 2);
  const corpus = items.find((item) => item.source === "corpus");
  assert.match(corpus.href, /^\/corpus\?/);
  assert.equal(
    (await (await asReader(`/api/publication-catalog/${corpus.id}`)).json())
      .total,
    1,
  );
  await t.test(
    "the catalogue finds published PDF notes by source directory",
    async () => {
      const pdf = {
        sourceKey: "archives/Éphémérides/observation.pdf",
        title: "Mesure météo",
        content: "%PDF-1.6\nDocument fictif",
      };
      const search = (scope) =>
        documentPage(
          new URLSearchParams({ q: "ePHEMERIDES", scope, format: "pdf" }),
        );
      assert.equal(
        (await post("/api/admin/import", { documents: [pdf] })).status,
        200,
      );
      assert.deepEqual((await search("metadata")).documents, []);
      assert.equal((await post("/api/admin/publish", {})).status, 200);
      const results = await search("metadata");
      assert.equal(results.total, 1);
      assert.deepEqual(
        results.documents.map(({ path }) => path),
        [pdf.sourceKey],
      );
      assert.deepEqual((await search("content")).documents, []);
    },
  );
  assert.equal(
    (
      await read(runtime, "/api/session", {
        method: "DELETE",
        headers: { cookie: reader, origin },
      })
    ).status,
    200,
  );
  assert.equal((await asReader("/api/documents")).status, 401);
});

test("portable note exports can restore originals accepted in a compressed ZIP", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-restore-"));
  const sourceDb = openLocalSqlite();
  const restoredDb = openLocalSqlite();
  t.after(async () => {
    await Promise.all([sourceDb.close(), restoredDb.close()]);
    await rm(root, { force: true, recursive: true });
  });
  const start = (db, folder) =>
    createPortableRuntime({
      db,
      blobs: privateFileBlobs(join(root, folder)),
      publicOrigin: origin,
      clock: () => at,
      adminToken,
      readerToken,
      ingestToken,
      source: { kind: "collector", identity: "portable-restore-test" },
    });
  const source = await start(sourceDb, "source");
  const admin = await login(source, adminToken);
  const original = Buffer.alloc(4 * 1024 * 1024, 97);
  const zip = zipEntries([["original.txt", original.toString("base64")]], {
    compress: true,
  });
  assert.equal(
    (
      await read(source, "/api/admin/import-zip", {
        method: "POST",
        headers: { cookie: admin, origin, "content-type": "application/zip" },
        body: zip,
      })
    ).status,
    200,
  );
  const publish = (runtime, cookie) =>
    read(runtime, "/api/admin/publish", {
      ...body({}),
      headers: { ...body(null).headers, cookie, origin },
    });
  assert.equal((await publish(source, admin)).status, 200);
  const archive = (runtime, cookie) =>
    read(runtime, "/api/export", { headers: { cookie } }).then((response) => {
      assert.equal(response.status, 200);
      return response.json();
    });
  const { documents } = await archive(source, admin);
  assert.equal(documents.length, 1);

  const target = await start(restoredDb, "restored");
  const targetAdmin = await login(target, adminToken);
  const restore = body({ documents, historical: true });
  assert.ok(restore.body.length > 4_500_000);
  const headers = { ...restore.headers, cookie: targetAdmin, origin };
  const compressed = gzipSync(restore.body);
  assert.ok(compressed.byteLength < 4_500_000);
  const imported = await read(target, "/api/admin/import", {
    ...restore,
    body: compressed,
    headers: { ...headers, "content-encoding": "gzip" },
  });
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).added, 1);
  const plain = await read(target, "/api/admin/import", {
    ...restore,
    headers,
  });
  assert.equal(plain.status, 200);
  assert.equal((await plain.json()).unchanged, 1);
  assert.equal((await publish(target, targetAdmin)).status, 200);
  const restored = await archive(target, targetAdmin);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  assert.equal(restored.documents.length, 1);
  assert.equal(
    hash(Buffer.from(restored.documents[0].dataBase64, "base64")),
    hash(original),
  );
});

test("the portable job catches up a missed evening publication after restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-schedule-"));
  const path = join(root, "runtime.sqlite");
  let db = openLocalSqlite(path);
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  let now = new Date("2030-06-30T18:05:00Z");
  const start = () =>
    createPortableRuntime({
      db,
      blobs: privateFileBlobs(join(root, "blobs")),
      publicOrigin: origin,
      clock: () => now,
      adminToken,
      readerToken,
      ingestToken,
      source: { kind: "collector", identity: "portable-schedule-test" },
    });
  let runtime = await start();
  await runtime.tick();
  const importNote = async (sourceKey) => {
    const cookie = await login(runtime, adminToken);
    const response = await read(runtime, "/api/admin/import", {
      ...body({ documents: [{ sourceKey, content: "# Note fictive" }] }),
      headers: { ...body(null).headers, cookie, origin },
    });
    assert.equal(response.status, 200);
  };
  const publications = async () => {
    const cookie = await login(runtime, readerToken);
    const response = await read(runtime, "/api/publications", {
      headers: { cookie },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  now = new Date("2030-07-01T16:00:00Z");
  await importNote("ancienne.md");
  await runtime.tick();
  assert.deepEqual(await publications(), []);

  await db.close();
  db = openLocalSqlite(path);
  now = new Date("2030-07-02T08:00:00Z");
  runtime = await start();
  await importNote("nouvelle.md");
  await runtime.tick();
  await runtime.tick();
  assert.deepEqual(
    (await publications()).map(({ date, files }) => ({ date, files })),
    [{ date: "2030-07-01", files: 1 }],
  );
  now = new Date("2030-07-02T18:00:00Z");
  await runtime.tick();
  assert.deepEqual(
    (await publications()).map(({ date, files }) => ({ date, files })),
    [
      { date: "2030-07-02", files: 1 },
      { date: "2030-07-01", files: 1 },
    ],
  );
});

test("the portable job retains its lease across a transient provider failure", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-retry-"));
  const db = openLocalSqlite(join(root, "runtime.sqlite"));
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  let snapshots = 0;
  let now = at;
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    publicOrigin: origin,
    clock: () => now,
    adminToken,
    readerToken,
    source: {
      kind: "s3",
      identity: "retry",
      async inventory() {
        if (snapshots++ === 0)
          throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
        return [fixture];
      },
      async open() {
        return new Response(bytes).body;
      },
    },
  });
  const admin = await login(runtime, adminToken);
  await read(runtime, "/api/admin/corpus-sync", {
    method: "POST",
    headers: { cookie: admin, origin },
  });
  assert.equal(await runtime.tick(now), false);
  assert.equal(
    await runtime.pendingAt(),
    new Date(now.getTime() + 10000).toISOString(),
  );
  assert.equal(await runtime.tick(now), false);
  now = new Date(now.getTime() + 10001);
  assert.equal(await runtime.tick(now), true);
  assert.equal(await runtime.tick(now), true);
  assert.equal(await runtime.tick(now), false);
  assert.equal(await runtime.pendingAt(), null);
  assert.equal(
    (
      await (
        await read(runtime, "/api/corpus?prefix=dossier/", {
          headers: { cookie: admin },
        })
      ).json()
    ).total,
    1,
  );
});

for (const kind of ["onedrive", "s3"]) {
  test(`portable ${kind} preserves the published original through an interrupted download and retries`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), `cahier-recovery-${kind}-`));
    const db = openLocalSqlite(join(root, "runtime.sqlite"));
    t.after(async () => {
      try {
        await db.close();
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    });

    const path = "notes.md";
    const initial = Buffer.from("Première version.");
    const updated = Buffer.from("Nouvelle version complète.");
    let current = initial;
    let revision = '"v1"';
    let downloads = 0;
    function open() {
      if (++downloads !== 2) return new Response(current).body;
      let interrupted = false;
      return new ReadableStream(
        {
          pull(controller) {
            if (interrupted)
              controller.error(new Error("download interrupted"));
            else controller.enqueue(current.subarray(0, 4));
            interrupted = true;
          },
        },
        { highWaterMark: 0 },
      );
    }

    const source =
      kind === "onedrive"
        ? oneDriveSource({
            driveId: "drive",
            folderId: "root",
            accessToken: async () => "fixture-token",
            fetcher: async (url) => {
              const entry = {
                id: "file",
                name: path,
                size: current.length,
                eTag: revision,
                file: { mimeType: "text/markdown" },
              };
              switch (url.pathname.split("/items/")[1]) {
                case "root":
                  return Response.json({
                    id: "root",
                    name: "Notes",
                    folder: {},
                  });
                case "root/children":
                  return Response.json({ value: [entry] });
                case "file":
                  return Response.json(entry);
                case "file/content":
                  return new Response(open());
                default:
                  assert.fail(`Unexpected Graph request ${url.pathname}`);
              }
            },
          })
        : s3Source({
            region: "eu-west-3",
            bucket: "fixture-bucket",
            client: {
              async send({ input }) {
                if (!input.Key)
                  return {
                    IsTruncated: false,
                    Contents: [
                      { Key: path, Size: current.length, ETag: revision },
                    ],
                  };
                assert.equal(input.Key, path);
                assert.equal(input.IfMatch, revision);
                return {
                  ContentLength: current.length,
                  ETag: revision,
                  Body: { transformToWebStream: open },
                };
              },
            },
          });
    let now = at;
    const runtime = await createPortableRuntime({
      db,
      source,
      blobs: privateFileBlobs(join(root, "blobs")),
      publicOrigin: origin,
      clock: () => now,
      adminToken,
      readerToken,
    });
    const cookie = await login(runtime, adminToken);
    async function queue() {
      assert.equal(
        (
          await read(runtime, "/api/admin/corpus-sync", {
            method: "POST",
            headers: { cookie, origin },
          })
        ).status,
        202,
      );
    }
    async function original(expected) {
      const listing = await read(runtime, "/api/corpus", {
        headers: { cookie },
      });
      assert.equal(listing.status, 200);
      const { files, snapshot } = await listing.json();
      assert.deepEqual(
        files.map((file) => file.path),
        [path],
      );
      assert.ok(snapshot);
      const download = await read(
        runtime,
        `/api/corpus/file?path=${path}&mode=download&snapshot=${snapshot}`,
        { headers: { cookie } },
      );
      assert.equal(download.status, 200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), expected);
      return snapshot;
    }

    await queue();
    await finish(runtime, now);
    const published = await original(initial);
    current = updated;
    revision = '"v2"';
    await queue();
    await finish(runtime, now);
    assert.equal(await original(initial), published);
    const retryAt = new Date(now.getTime() + 10_000);
    await finish(runtime, now);
    assert.equal(await runtime.pendingAt(), retryAt.toISOString());
    assert.equal(downloads, 2);

    now = retryAt;
    await finish(runtime, now);
    assert.notEqual(await original(updated), published);
    assert.equal(downloads, 3);
    assert.equal(await runtime.pendingAt(), null);
  });
}

for (const [engine, url] of databases) {
  test(
    `portable ${engine} resumes OneDrive from the saved page and verifies a fresh inventory before publication`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "cahier-inventory-resume-"));
      const db = database(engine, url, join(root, "runtime.sqlite"));
      t.after(async () => {
        try {
          await db.close();
        } finally {
          await rm(root, { force: true, recursive: true });
        }
      });
      let now = at;
      let listings = 0;
      const unavailable = [429, 410];
      let changeConfirmation = false;
      let revision = 1;
      const requests = [];
      const children =
        "https://graph.microsoft.com/v1.0/drives/drive/items/folder/children";
      const entry = (id, version = revision) => ({
        id,
        name: `${id}.md`,
        size: id.length,
        eTag: `"${version}"`,
        file: { mimeType: "text/markdown" },
      });
      const source = oneDriveSource({
        driveId: "drive",
        folderId: "folder",
        accessToken: async () => "fixture-token",
        fetcher: async (target) => {
          const url = new URL(target);
          const tail = url.pathname.split("/items/")[1];
          if (tail === "folder") {
            requests.push("root");
            listings++;
            return Response.json({ id: "folder", name: "Notes", folder: {} });
          }
          if (tail.endsWith("/content"))
            return new Response(tail.split("/")[0]);
          if (tail === "one" || tail === "two")
            return Response.json(entry(tail));
          assert.equal(tail, "folder/children");
          const cursor = url.searchParams.get("cursor");
          requests.push(cursor || "first");
          if (!cursor)
            return Response.json({
              value: [entry("one")],
              "@odata.nextLink": `${children}?cursor=second`,
            });
          assert.equal(cursor, "second");
          if (unavailable.length)
            return new Response(null, { status: unavailable.shift() });
          const version =
            changeConfirmation && listings === 5 ? revision + 1 : revision;
          return Response.json({ value: [entry("two", version)] });
        },
      });
      const setup = {
        db,
        source,
        blobs: privateFileBlobs(join(root, "blobs")),
        publicOrigin: origin,
        clock: () => now,
        adminToken,
        readerToken,
      };
      let runtime = await createPortableRuntime(setup);
      const cookie = await login(runtime, adminToken);
      const queue = async () =>
        assert.equal(
          (
            await read(runtime, "/api/admin/corpus-sync", {
              method: "POST",
              headers: { cookie, origin },
            })
          ).status,
          202,
        );
      const published = async () =>
        (await read(runtime, "/api/corpus", { headers: { cookie } })).json();

      await queue();
      assert.equal(await runtime.tick(now), true);
      assert.equal(await runtime.tick(now), true);
      assert.equal(await runtime.tick(now), false);
      assert.equal((await published()).snapshot, null);
      assert.deepEqual(requests, ["root", "first", "second"]);

      const resume = new Date(now.getTime() + 10_000);
      assert.equal(await runtime.pendingAt(), resume.toISOString());
      now = resume;
      runtime = await createPortableRuntime(setup);
      assert.equal(await runtime.tick(now), false);
      assert.deepEqual(requests, ["root", "first", "second", "second"]);
      now = new Date(now.getTime() + 10_000);
      await finish(runtime, now, 20);
      assert.deepEqual(requests, [
        "root",
        "first",
        "second",
        "second",
        "root",
        "first",
        "second",
        "root",
        "first",
        "second",
      ]);
      const first = await published();
      assert.ok(first.snapshot);
      assert.deepEqual(
        first.files.map(({ path }) => path),
        ["one.md", "two.md"],
      );

      revision++;
      changeConfirmation = true;
      await queue();
      await finish(runtime, now, 20);
      assert.equal((await published()).snapshot, first.snapshot);
      const [failed] = await db.query(
        "SELECT error_code FROM cahier_runs WHERE stage='failed'",
      );
      assert.equal(failed.error_code, "SOURCE_CHANGED_REINVENTORY_REQUIRED");
      assert.deepEqual(
        await db.query("SELECT run_id FROM cahier_inventory_scan"),
        [],
      );
    },
  );
}

for (const [engine, url] of databases) {
  test(
    `portable ${engine} separates plain and HTML search for identical originals and reads legacy index rows`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), `cahier-search-${engine}-`));
      const db = database(engine, url, join(root, "runtime.sqlite"));
      t.after(async () => {
        await db.close();
        await rm(root, { force: true, recursive: true });
      });
      const htmlFirst =
        '<p class="marqueuralpha">Texte visible caf<em>&eacute;</em> et L&#x00E9;a</p>' +
        '<p><a href="ancien.md#lecture">Note ancienne</a></p>' +
        "<style>.stylemarker { color: red }</style><script>scriptmarker</script>";
      const plainFirst = '<p class="marqueurbeta">Texte visible</p>';
      const legacyText = "Document ancien conservé.";
      const originals = new Map([
        ["premier.HTM", htmlFirst],
        ["second.txt", plainFirst],
        ["ancien.md", legacyText],
      ]);
      let now = at;
      const setup = {
        db,
        blobs: privateFileBlobs(join(root, "blobs")),
        publicOrigin: origin,
        clock: () => now,
        adminToken,
        readerToken,
        source: {
          kind: "directory",
          identity: "portable-search-formats",
          async inventory() {
            return [...originals.keys()].map((path) => ({
              id: path,
              path,
              revision: "1",
              bytes: null,
              modifiedAt: null,
              mime: null,
            }));
          },
          async open({ path }) {
            return new Response(originals.get(path)).body;
          },
        },
      };
      let runtime = await createPortableRuntime(setup);
      const admin = await login(runtime, adminToken);
      const reader = await login(runtime, readerToken);
      const publish = async () => {
        const response = await read(runtime, "/api/admin/corpus-sync", {
          method: "POST",
          headers: { cookie: admin, origin },
        });
        assert.equal(response.status, 202);
        await finish(runtime, now);
      };
      const readerGet = async (path) => {
        const response = await read(runtime, path, {
          headers: { cookie: reader },
        });
        assert.equal(response.status, 200);
        return response.json();
      };
      const search = async (q) => {
        const query = new URLSearchParams({ q, scope: "content" });
        return (await readerGet(`/api/corpus?${query}`)).files;
      };
      await publish();
      now = new Date(at.getTime() + 1000);
      originals.set("premier.TXT", htmlFirst);
      originals.set("second.html", plainFirst);
      await publish();

      for (const [token, expected] of [
        ["marqueuralpha", "premier.TXT"],
        ["marqueurbeta", "second.txt"],
      ]) {
        const [file, ...others] = await search(`visible ${token}`);
        assert.deepEqual(others, []);
        assert.equal(file?.path, expected);
        assert.ok(file.snippet.includes(`<p class="${token}">`));
      }
      const visible = await search("visible");
      assert.deepEqual(visible.map(({ path }) => path).sort(), [
        "premier.HTM",
        "premier.TXT",
        "second.html",
        "second.txt",
      ]);
      assert.doesNotMatch(
        visible.find(({ path }) => path === "second.html").snippet,
        /marqueurbeta/,
      );
      const [decoded, ...otherTexts] = await search("café léa");
      assert.deepEqual(otherTexts, []);
      assert.equal(decoded?.path, "premier.HTM");
      assert.match(decoded.snippet, /café et Léa Note ancienne/);
      for (const token of ["eacute", "stylemarker", "scriptmarker"]) {
        assert.deepEqual(
          (await search(token)).map(({ path }) => path),
          ["premier.TXT"],
        );
      }
      const htmlRelations = await readerGet(
        "/api/corpus/relations?path=premier.HTM",
      );
      assert.deepEqual(
        htmlRelations.outgoing.map(({ path, fragment }) => [path, fragment]),
        [["ancien.md", "lecture"]],
      );

      const legacyHash = createHash("sha256").update(legacyText).digest("hex");
      const conflictingHash = createHash("sha256")
        .update(plainFirst)
        .digest("hex");
      await db.transaction(async (tx) => {
        const hashes = [legacyHash, conflictingHash];
        await tx.execute(
          `INSERT INTO cahier_search(content_hash,body)
           SELECT content_hash,body FROM cahier_search_bodies WHERE kind=0 AND content_hash IN (?,?)`,
          hashes,
        );
        await tx.execute(
          `INSERT INTO cahier_terms(term_hash,content_hash)
           SELECT term_hash,content_hash FROM cahier_search_terms WHERE kind=0 AND content_hash IN (?,?)`,
          hashes,
        );
        await tx.execute(
          "DELETE FROM cahier_search_bodies WHERE content_hash=?",
          [legacyHash],
        );
        await tx.execute(
          "DELETE FROM cahier_search_terms WHERE content_hash=?",
          [legacyHash],
        );
      });
      runtime = await createPortableRuntime(setup);
      assert.deepEqual(
        (await search("conservé")).map(({ path }) => path),
        ["ancien.md"],
      );
      assert.deepEqual(
        (await search("marqueurbeta")).map(({ path }) => path),
        ["second.txt"],
      );
      const relations = await readerGet("/api/corpus/relations?path=ancien.md");
      assert.equal(relations.analyzed, true);
      assert.equal(relations.index.indexed, 5);
    },
  );
}
