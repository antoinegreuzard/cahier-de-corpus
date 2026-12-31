import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import {
  collectCorpus,
  collectorPartBytes,
} from "../../scripts/collect-corpus.ts";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import {
  hostedSourceFixtures,
  resetHostedSourceFixture,
} from "../helpers/portable-source-fixtures.mjs";

const origin = "https://corpus.example.test";
const admin = "fixture-native-worker-admin-token-321";
const reader = "fixture-native-worker-reader-token-321";
const token = "fixture-native-worker-ingest-token-321";
const coverage = process.env.CAHIER_WORKER_COVERAGE === "true";
const workerName = "cahier-native-worker-fixture";
const nativeEntry = `export { default, CahierCorpus } from "./worker/portable.ts";`;
let nativeBundle;

async function bundle(contents) {
  const directory = await mkdtemp(join(tmpdir(), "cahier-native-worker-"));
  try {
    const config = join(directory, "wrangler.json");
    await writeFile(
      join(directory, "entry.ts"),
      contents.replaceAll(
        '"./worker/portable.ts"',
        JSON.stringify(
          resolve(coverage ? ".local/coverage-src" : ".", "worker/portable.ts"),
        ),
      ),
    );
    await writeFile(
      config,
      JSON.stringify({
        name: workerName,
        main: "entry.ts",
        compatibility_date: "2026-10-24",
        compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
        alias: {
          "@aws-sdk/xml-builder": resolve(
            "node_modules/@aws-sdk/xml-builder/dist-cjs/index.js",
          ),
        },
      }),
    );
    await promisify(execFile)(
      process.execPath,
      [
        resolve("node_modules/wrangler/bin/wrangler.js"),
        "deploy",
        "--dry-run",
        "--config",
        config,
        "--outdir",
        join(directory, "bundle"),
      ],
      {
        env: {
          ...process.env,
          WRANGLER_SEND_METRICS: "false",
          XDG_CONFIG_HOME: join(directory, "config"),
        },
      },
    );
    const script = await readFile(
      join(directory, "bundle", "entry.js"),
      "utf8",
    );
    assert.equal(
      script.includes("__coverage__"),
      coverage,
      "Instrumentation inattendue du Worker portable de test.",
    );
    return script;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function worker(t, contents, options = {}) {
  const script =
    contents === nativeEntry
      ? await (nativeBundle ??= bundle(contents))
      : await bundle(contents);
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      name: workerName,
      modules: true,
      script,
      compatibilityDate: "2026-10-24",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      cf: false,
      r2Buckets: ["CAHIER_ORIGINALS"],
      ...(coverage ? { inspectorPort: 0, inspectorHost: "127.0.0.1" } : {}),
      ...options,
    }),
  );
  t.after(async () => {
    try {
      if (coverage) {
        const { collectWorker } =
          await import("../../scripts/test-coverage/worker.mjs");
        await collectWorker(runtime, workerName);
      }
    } finally {
      await runtime.dispose();
    }
  });
  return runtime;
}

async function collectedCorpus(t, bytes, assemblyTimeout) {
  const runtime = await worker(t, nativeEntry, {
    durableObjects: {
      CAHIER_ARCHIVE: { className: "CahierCorpus", useSQLite: true },
    },
    bindings: {
      CAHIER_DATABASE_ENGINE: "sqlite",
      CAHIER_CORPUS_STORAGE_LIMIT: String(bytes * 2),
      CAHIER_INGEST_TOKEN: token,
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_ID: "portable-worker-fixture",
      CAHIER_ADMIN_TOKEN: admin,
      CAHIER_VIEWER_TOKEN: reader,
      PUBLIC_APP_ORIGIN: origin,
    },
  });
  const request = (path, options) =>
    runtime.dispatchFetch(origin + path, options);
  const access = { authorization: `Bearer ${admin}` };
  const health = await request("/api/health");
  assert.equal(health.status, 200, await health.clone().text());
  assert.equal((await request("/api/corpus")).status, 401);
  const session = await request("/api/session", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token: reader }),
  });
  assert.equal(session.status, 200, await session.clone().text());
  const cookie = session.headers.get("set-cookie").split(";")[0];
  assert.match(
    session.headers.get("set-cookie"),
    /SameSite=Strict; Max-Age=28800; Secure/,
  );
  assert.equal(
    (await request("/api/admin/status", { headers: { cookie } })).status,
    401,
  );
  const partPattern = (part) => 17 + (part % 239);
  const entries = [
    {
      id: "document",
      path: "document.bin",
      revision: "fixed-revision",
      modifiedAt: "2026-03-16T13:00:00Z",
      mime: null,
      bytes,
    },
  ];
  const partsSent = new Set();
  const result = await collectCorpus({
    origin,
    token,
    source: {
      kind: "directory",
      identity: "portable-worker-fixture",
      async inventory() {
        return entries;
      },
      async open() {
        let offset = 0;
        return new ReadableStream({
          pull(controller) {
            if (offset >= bytes) {
              controller.close();
              return;
            }
            const length = Math.min(128 * 1024, bytes - offset);
            controller.enqueue(
              new Uint8Array(length).fill(
                partPattern(Math.floor(offset / collectorPartBytes)),
              ),
            );
            offset += length;
          },
        });
      },
    },
    fetcher(url, options) {
      if (url.pathname === "/api/corpus-ingest/part") {
        assert(options.body.byteLength <= collectorPartBytes);
        partsSent.add(url.searchParams.get("part"));
      }
      return runtime.dispatchFetch(url, options);
    },
  });
  assert.equal(result.queued, true);
  assert.equal(partsSent.size, Math.ceil(bytes / collectorPartBytes));
  let pending;
  const deadline = Date.now() + assemblyTimeout;
  while (Date.now() < deadline) {
    const status = await (
      await request("/api/admin/status", { headers: access })
    ).json();
    pending = status.corpusPending;
    if (pending) break;
    const current = await (
      await request("/api/corpus", { headers: { cookie } })
    ).json();
    if (current.total) break;
    await delay(50);
  }
  if (pending) {
    const published = await request("/api/admin/publish", {
      method: "POST",
      headers: { ...access, origin, "content-type": "application/json" },
      body: JSON.stringify({ corpusRunId: pending.runId }),
    });
    assert.equal(published.status, 200, await published.clone().text());
  }
  const finalPart = Math.ceil(bytes / collectorPartBytes) - 1;
  const boundary = finalPart * collectorPartBytes;
  const from = boundary - 2;
  const to = boundary + 1;
  const ranged = await request(
    "/api/corpus/file?path=document.bin&mode=download",
    {
      headers: { cookie, range: `bytes=${from}-${to}` },
    },
  );
  if (ranged.status !== 206) await ranged.body?.cancel();
  assert.equal(ranged.status, 206);
  assert.equal(
    ranged.headers.get("content-range"),
    `bytes ${from}-${to}/${bytes}`,
  );
  assert.deepEqual(
    [...new Uint8Array(await ranged.arrayBuffer())],
    [
      partPattern(finalPart - 1),
      partPattern(finalPart - 1),
      partPattern(finalPart),
      partPattern(finalPart),
    ],
  );
  const bucket = await runtime.getR2Bucket("CAHIER_ORIGINALS");
  const cleanupDeadline = Date.now() + 15_000;
  let objects;
  let corpusStorage;
  do {
    // The purge is counted only after its objects are deleted. Listing them
    // after the status keeps the list at least as recent as the total.
    ({ corpusStorage } = await (
      await request("/api/admin/status", { headers: access })
    ).json());
    objects = (await bucket.list()).objects;
    if (corpusStorage.totalPruned.bytes === bytes) break;
    await delay(50);
  } while (Date.now() < cleanupDeadline);
  assert.deepEqual(
    objects.map((object) => [object.key.split("/")[0], object.size]),
    [["originals", bytes]],
  );
  assert.equal(corpusStorage.fileLimit, bytes * 2);
  assert.equal(corpusStorage.storedBytes, bytes);
  assert.equal(corpusStorage.reservedBytes, 0);
  assert.equal(corpusStorage.protectedBytes, bytes);
  assert.equal(corpusStorage.totalPruned.bytes, bytes);
}

test("native Cloudflare SQLite coordinates collector uploads, private sessions and ranged R2 downloads", (t) =>
  collectedCorpus(t, collectorPartBytes + 4, 5000));

test(
  "native Cloudflare assembles a 256 MiB original from bounded collector parts",
  {
    skip:
      process.env.CAHIER_TEST_PORTABLE_LARGE !== "1" &&
      "Set CAHIER_TEST_PORTABLE_LARGE=1 to run the maximum-size fixture",
    timeout: 180_000,
  },
  (t) => collectedCorpus(t, 256 * 1024 * 1024, 120_000),
);

test("native Cloudflare SQLite resolves more than five linked folders", async (t) => {
  const runtime = await worker(t, nativeEntry, {
    durableObjects: {
      CAHIER_ARCHIVE: { className: "CahierCorpus", useSQLite: true },
    },
    bindings: {
      CAHIER_DATABASE_ENGINE: "sqlite",
      CAHIER_INGEST_TOKEN: token,
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_ID: "portable-worker-fixture",
      CAHIER_ADMIN_TOKEN: admin,
      CAHIER_VIEWER_TOKEN: reader,
      PUBLIC_APP_ORIGIN: origin,
    },
  });
  const folders = Array.from({ length: 32 }, (_, i) => `dossier-${i}/`);
  // Enough terms for several batches of the index.
  const terms = Array.from({ length: 2500 }, (_, i) => `terme${i}`).join(" ");
  const files = new Map([
    [
      "index.md",
      `${folders.map((folder) => `[lien](${folder})`).join("\n")}\n${terms}`,
    ],
    ...folders.map((folder) => [`${folder}piece.txt`, folder]),
  ]);
  await collectCorpus({
    origin,
    token,
    source: {
      kind: "directory",
      identity: "portable-worker-fixture",
      inventory: async () =>
        [...files].map(([path, body]) => ({
          id: path,
          path,
          revision: "1",
          modifiedAt: null,
          mime: null,
          bytes: Buffer.byteLength(body),
        })),
      open: async ({ id }) => new Response(files.get(id)).body,
    },
    fetcher: (url, options) => runtime.dispatchFetch(url, options),
  });
  const request = (path, options) =>
    runtime.dispatchFetch(origin + path, options);
  const headers = { origin, authorization: `Bearer ${admin}` };
  const deadline = Date.now() + 30_000;
  for (;;) {
    const { corpusPending } = await (
      await request("/api/admin/status", { headers })
    ).json();
    if (corpusPending) {
      const published = await request("/api/admin/publish", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ corpusRunId: corpusPending.runId }),
      });
      assert.equal(published.status, 200, await published.clone().text());
    }
    const current = await (await request("/api/corpus", { headers })).json();
    if (current.total) break;
    assert.ok(Date.now() < deadline, "The corpus was not published.");
    await delay(50);
  }
  const response = await request("/api/corpus/relations?path=index.md", {
    headers,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(
    (await response.json()).outgoing
      .map(({ path, state }) => [path, state])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
    folders.sort().map((folder) => [folder, "available"]),
  );
  const search = await request(
    "/api/corpus?scope=content&q=terme0%20terme2499",
    { headers },
  );
  assert.deepEqual(
    (await search.json()).files.map(({ path }) => path),
    ["index.md"],
  );
});

test("native Cloudflare SQLite opens an inventory larger than one stored value", async (t) => {
  const runtime = await worker(t, nativeEntry, {
    durableObjects: {
      CAHIER_ARCHIVE: { className: "CahierCorpus", useSQLite: true },
    },
    bindings: {
      CAHIER_DATABASE_ENGINE: "sqlite",
      CAHIER_INGEST_TOKEN: token,
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_ID: "portable-worker-fixture",
      CAHIER_ADMIN_TOKEN: admin,
      CAHIER_VIEWER_TOKEN: reader,
      PUBLIC_APP_ORIGIN: origin,
    },
  });
  // Durable SQLite refuses a value of more than 2 MB.
  const files = Array.from({ length: 1500 }, (_, i) => ({
    id: String(i),
    path: `${"é".repeat(1000)}/${i}.txt`,
    revision: "1",
    modifiedAt: null,
    mime: null,
    bytes: 1,
  }));
  assert.ok(Buffer.byteLength(JSON.stringify(files)) > 2_000_000);
  const response = await runtime.dispatchFetch(
    `${origin}/api/corpus-ingest/begin`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ files }),
    },
  );
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(
    (await response.json()).missing
      .map(({ id }) => Number(id))
      .sort((a, b) => a - b),
    files.map((_, i) => i),
  );
});

test("native R2 multipart handles unknown lengths and rejects a wrong declared size", async (t) => {
  const runtime = await worker(
    t,
    `
    import { privateR2Blobs } from "./worker/portable.ts";
    export default { async fetch(_request, env) {
      const blobs = privateR2Blobs(env.CAHIER_ORIGINALS);
      const length = 8 * 1024 * 1024;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(length).fill(11));
          controller.enqueue(Uint8Array.of(22, 33));
          controller.close();
        },
      });
      await blobs.write("fixture", body, null);
      const head = await blobs.head("fixture");
      const range = await new Response(await blobs.open("fixture", { offset: length - 1, length: 3 })).arrayBuffer();
      await blobs.remove("fixture");
      let failed = false;
      try { await blobs.write("wrong", new Response("short").body, 20); }
      catch { failed = true; }
      return Response.json({ head, range: [...new Uint8Array(range)], failed, remaining: await blobs.head("wrong") });
    } };
  `,
  );
  const response = await runtime.dispatchFetch(origin);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), {
    head: { bytes: 8 * 1024 * 1024 + 2 },
    range: [11, 22, 33],
    failed: true,
    remaining: null,
  });
});

for (const [engine, url] of [
  ["sqlite", undefined],
  ["postgres", process.env.CAHIER_TEST_HYPERDRIVE_POSTGRES_URL],
  ["mariadb", process.env.CAHIER_TEST_HYPERDRIVE_MARIADB_URL],
]) {
  test(
    `native Cloudflare ${engine} selects all sources and keeps authorization private`,
    {
      skip:
        engine !== "sqlite" &&
        !url &&
        "An isolated SQL fixture for this Worker is not configured",
    },
    async (t) => {
      if (url) t.after(() => resetHostedSourceFixture({ driver: engine, url }));
      for (const [index, [kind, settings]] of hostedSourceFixtures.entries()) {
        if (url && index > 0)
          await resetHostedSourceFixture({ driver: engine, url });
        await t.test(kind, async (sourceTest) => {
          const runtime = await worker(sourceTest, nativeEntry, {
            durableObjects: {
              CAHIER_ARCHIVE: { className: "CahierCorpus", useSQLite: true },
            },
            ...(url ? { hyperdrives: { CAHIER_HYPERDRIVE: url } } : {}),
            bindings: {
              ...settings,
              CAHIER_DATABASE_ENGINE: engine,
              CAHIER_INGEST_TOKEN: token,
              CAHIER_ADMIN_TOKEN: admin,
              CAHIER_VIEWER_TOKEN: reader,
              PUBLIC_APP_ORIGIN: origin,
            },
            outboundService: () => {
              throw new Error(
                "The configuration test must not contact a corpus provider",
              );
            },
          });
          const request = (path, options) =>
            runtime.dispatchFetch(origin + path, options);
          const headers = {
            origin,
            authorization: `Bearer ${admin}`,
            "content-type": "application/json",
          };
          const [health, coldAccess] = await Promise.all([
            request("/api/health"),
            request("/api/access"),
          ]);
          assert.equal(health.status, 200, await health.clone().text());
          assert.equal(coldAccess.status, 200, await coldAccess.clone().text());
          if (url && kind === "directory") {
            assert.ok(
              ["127.0.0.1", "localhost", "[::1]"].includes(
                new URL(url).hostname,
              ),
            );
            const db = openPortableDatabase({ driver: engine, url });
            try {
              const removed = await db.execute(
                "DELETE FROM cahier_config WHERE name='home' AND value=''",
              );
              assert.equal(removed.changes, 1);
              const warm = await Promise.all([
                request("/api/health"),
                request("/api/access"),
              ]);
              assert.deepEqual(
                warm.map(({ status }) => status),
                [200, 200],
              );
              assert.deepEqual(
                await db.query(
                  "SELECT value FROM cahier_config WHERE name='home'",
                ),
                [],
              );
            } finally {
              try {
                await db.execute(`INSERT INTO cahier_config(name,value)
                  SELECT 'home','' WHERE NOT EXISTS (SELECT 1 FROM cahier_config WHERE name='home')`);
              } finally {
                await db.close();
              }
            }
          }
          const anonymous = await request("/api/corpus");
          assert.equal(anonymous.status, 401);
          assert.match(
            anonymous.headers.get("cache-control"),
            /private, no-store/,
          );
          assert.equal((await request("/api/admin/corpus-sync")).status, 401);
          const status = await request("/api/admin/corpus-sync", { headers });
          if (kind === "directory") {
            assert.equal(status.status, 404);
            assert.deepEqual(await status.json(), {
              error: "CORPUS_COLLECTOR_REQUIRED",
            });
          } else {
            assert.equal(status.status, 200, await status.clone().text());
            assert.deepEqual(await status.json(), { source: kind, job: null });
          }
          let grant;
          let key = reader;
          if (kind === "directory") {
            const created = await request("/api/admin/readers", {
              method: "POST",
              headers,
              body: JSON.stringify({ kind: "key", label: "Lecteur fictif" }),
            });
            assert.equal(created.status, 201, await created.clone().text());
            ({ grant, key } = await created.json());
          }
          const createdSession = await request("/api/session", {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: JSON.stringify({ token: key }),
          });
          assert.equal(
            createdSession.status,
            200,
            await createdSession.clone().text(),
          );
          const cookie = createdSession.headers.get("set-cookie").split(";")[0];
          assert.equal(
            (await request("/api/corpus", { headers: { cookie } })).status,
            200,
          );
          assert.equal(
            (await request("/api/admin/corpus-sync", { headers: { cookie } }))
              .status,
            401,
          );
          // The second export needs the reservation of the first to be freed.
          for (let attempt = 0; attempt < 2; attempt++) {
            const archive = await request("/api/export", {
              headers: { cookie },
            });
            assert.equal(archive.status, 200, await archive.clone().text());
            assert.deepEqual((await archive.json()).documents, []);
          }
          if (grant) {
            const revoked = await request(`/api/admin/readers/${grant.id}`, {
              method: "DELETE",
              headers,
            });
            assert.equal(revoked.status, 200, await revoked.clone().text());
          } else {
            const ended = await request("/api/session", {
              method: "DELETE",
              headers: { origin, cookie },
            });
            assert.equal(ended.status, 200, await ended.clone().text());
          }
          assert.equal(
            (await request("/api/corpus", { headers: { cookie } })).status,
            401,
          );
        });
      }
    },
  );
}
