import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { configuredCorpusSource } from "../../server/corpus-sources/index.ts";
import {
  privateFileBlobs,
  startPortableNode,
} from "../../server/portable/node.ts";

const origin = "https://cahier.example.test";
const adminToken = "local-fixture-portable-admin-token";
const readerToken = "local-fixture-portable-reader-token";
const sourceText = "# Corpus fictif\nArchive de test.";
const source = {
  kind: "directory",
  identity: "portable-node-http-test",
  async inventory() {
    return [
      {
        id: "file",
        path: "test.md",
        revision: "test-1",
        modifiedAt: null,
        mime: "text/markdown",
        bytes: Buffer.byteLength(sourceText),
      },
    ];
  },
  async open() {
    return new Response(sourceText).body;
  },
};

async function temporary(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

function raw(port, method, path) {
  return new Promise((resolve, reject) => {
    const incoming = request(
      { host: "127.0.0.1", port, method, path },
      (response) => {
        const body = [];
        response.on("data", (chunk) => body.push(chunk));
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(body).toString(),
          }),
        );
      },
    );
    incoming.on("error", reject);
    incoming.end();
  });
}

test("portable private files validate keys and lengths, support byte ranges, and remove temporary writes", async (t) => {
  const directory = await temporary(t, "cahier-private-files-");
  const blobs = privateFileBlobs(directory);
  const key = `notes/${"a".repeat(32)}`;
  assert.equal(await blobs.open(key), null);
  await assert.rejects(blobs.open("notes/../outside"), /INVALID_STORAGE_KEY/);
  await assert.rejects(
    blobs.write(key, new Response("short").body, 20),
    /FILE_SIZE_MISMATCH/,
  );
  assert.equal(await blobs.open(key), null);
  await blobs.write(key, new Response("abcdef").body, null);
  assert.equal(await new Response(await blobs.open(key)).text(), "abcdef");
  assert.equal(
    await new Response(await blobs.open(key, { offset: 2, length: 3 })).text(),
    "cde",
  );
  assert.equal(
    await new Response(await blobs.open(key, { offset: 0, length: 0 })).text(),
    "",
  );
  await blobs.remove(key);
  await blobs.remove(key);
  assert.equal(await blobs.open(key), null);
});

test("portable Node serves private originals and sessions after restarting without the source", async (t) => {
  const root = await temporary(t, "cahier-portable-node-");
  const dataDir = join(root, "state");
  const corpusDir = join(root, "corpus");
  await mkdir(dataDir);
  await mkdir(corpusDir);
  await writeFile(join(corpusDir, "test.md"), sourceText);
  const source = configuredCorpusSource(
    { CORPUS_SOURCE: "directory", CORPUS_SOURCE_DIR: corpusDir },
    dataDir,
  );
  const options = {
    engine: "sqlite",
    dataDir,
    source,
    adminToken,
    readerToken,
    env: { HOST: "127.0.0.1", PORT: "0", PUBLIC_APP_ORIGIN: origin },
  };
  const started = await startPortableNode(options);
  t.after(() => started.stop());
  const { address, port } = started.server.address();
  assert.equal(address, "127.0.0.1");
  const server = `http://${address}:${port}`;
  const get = (path, headers) => fetch(server + path, { headers });
  const post = (path, payload, headers = {}) =>
    fetch(server + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...headers },
      body: JSON.stringify(payload),
    });
  const health = await get("/api/health");
  assert.deepEqual(await health.json(), { ok: true });
  assert.match(health.headers.get("cache-control"), /private.*no-store/);
  assert.equal(
    (await fetch(server + "/api/health", { method: "HEAD" })).status,
    200,
  );
  assert.equal((await raw(port, "HEAD", "/api/health")).body, "");
  assert.equal(
    (await raw(port, "GET", "//elsewhere.example.test/api/health")).status,
    400,
  );
  const unsupported = await raw(port, "TRACE", "/api/health");
  assert.equal(unsupported.status, 500);
  assert.equal(unsupported.body, "");
  assert.match(unsupported.headers["cache-control"], /private.*no-store/);
  assert.equal((await get("/api/documents")).status, 401);
  const wrongOrigin = await post(
    "/api/session",
    { token: readerToken },
    { host: "other.example.test", origin: "https://other.example.test" },
  );
  assert.equal(wrongOrigin.status, 403);
  assert.deepEqual(await wrongOrigin.json(), { error: "Origine refusée." });

  const login = await post("/api/session", { token: readerToken });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  assert.match(login.headers.getSetCookie()[0], /Secure/);
  assert.equal(
    (await (await get("/api/access", { cookie })).json()).role,
    "reader",
  );
  assert.equal((await get("/api/admin/status", { cookie })).status, 401);
  const access = { authorization: `Bearer ${adminToken}` };
  const notes = [
    { sourceKey: "note.md", content: "# Note fictive\nTexte de test." },
  ];
  const imported = await post(
    "/api/admin/import",
    { documents: notes },
    access,
  );
  assert.deepEqual(await imported.json(), {
    added: 1,
    updated: 0,
    unchanged: 0,
  });
  assert.deepEqual(await (await get("/api/documents", { cookie })).json(), []);
  const published = await post("/api/admin/publish", {}, access);
  assert.equal((await published.json()).publication.count, 1);
  const [document] = await (await get("/api/documents", { cookie })).json();
  const original = await get(`/api/documents/${document.id}/download/1`, {
    cookie,
  });
  assert.match(original.headers.get("content-disposition"), /attachment/);
  assert.equal(await original.text(), notes[0].content);

  const syncing = await post("/api/admin/corpus-sync", {}, access);
  assert.equal(syncing.status, 202);
  for (let attempt = 0; attempt < 75; attempt++) {
    const status = await (await get("/api/admin/status", access)).json();
    if (status.corpusPending) {
      const release = await post(
        "/api/admin/publish",
        { corpusRunId: status.corpusPending.runId },
        access,
      );
      assert.equal(release.status, 200);
      break;
    }
    if ((await (await get("/api/corpus", { cookie })).json()).total) break;
    await delay(50);
  }
  const catalogue = await (await get("/api/corpus", { cookie })).json();
  assert.equal(catalogue.total, 1);
  const part = await get("/api/corpus/file?path=test.md&mode=download", {
    cookie,
    range: "bytes=0-6",
  });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "# Corpu");
  await started.stop();
  await started.stop();
  await rm(corpusDir, { recursive: true });

  const reopened = await startPortableNode(options);
  t.after(() => reopened.stop());
  const afterRestart = `http://127.0.0.1:${reopened.server.address().port}`;
  assert.equal(
    (
      await (
        await fetch(afterRestart + "/api/access", { headers: { cookie } })
      ).json()
    ).role,
    "reader",
  );
  assert.equal(
    (
      await (
        await fetch(afterRestart + "/api/documents", { headers: { cookie } })
      ).json()
    )[0].id,
    document.id,
  );
  const archived = await fetch(
    afterRestart + "/api/corpus/file?path=test.md&mode=download",
    { headers: { cookie } },
  );
  assert.equal(archived.status, 200);
  assert.equal(await archived.text(), sourceText);
});

test("the public Node demo serves anonymous readers and disables privileged HTTP routes", async (t) => {
  const dataDir = await temporary(t, "cahier-portable-demo-");
  const options = {
    engine: "sqlite",
    dataDir,
    source,
    adminToken,
    readerToken,
    env: { HOST: "127.0.0.1", PORT: "0", PUBLIC_APP_ORIGIN: origin },
  };
  const call = (node, path, init) =>
    fetch(`http://127.0.0.1:${node.server.address().port}${path}`, init);
  const adminHeaders = {
    authorization: `Bearer ${adminToken}`,
    "content-type": "application/json",
    origin,
  };
  const privateNode = await startPortableNode(options);
  try {
    assert.equal((await call(privateNode, "/api/corpus")).status, 401);
    const queued = await call(privateNode, "/api/admin/corpus-sync", {
      method: "POST",
      headers: adminHeaders,
    });
    assert.equal(queued.status, 202);
    for (let attempt = 0; attempt < 75; attempt++) {
      const current = await call(privateNode, "/api/corpus", {
        headers: adminHeaders,
      });
      if ((await current.json()).snapshot) break;
      const status = await call(privateNode, "/api/admin/status", {
        headers: adminHeaders,
      });
      const { corpusPending } = await status.json();
      if (corpusPending) {
        const published = await call(privateNode, "/api/admin/publish", {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ corpusRunId: corpusPending.runId }),
        });
        assert.equal(published.status, 200);
        break;
      }
      await delay(50);
    }
  } finally {
    await privateNode.stop();
  }

  const demo = await startPortableNode({ ...options, publicDemo: true });
  t.after(() => demo.stop());
  const access = await call(demo, "/api/access");
  assert.equal(access.status, 200);
  const permissions = await access.json();
  assert.equal(permissions.allowed, true);
  assert.equal(permissions.role, "reader");
  assert.equal(permissions.demo, true);
  assert.equal(access.headers.has("set-cookie"), false);

  const catalog = await call(demo, "/api/corpus");
  assert.equal(catalog.status, 200);
  assert.deepEqual(
    (await catalog.json()).files.map(({ path }) => path),
    ["test.md"],
  );
  const original = "/api/corpus/file?path=test.md&mode=download";
  const download = await call(demo, original);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), sourceText);
  const head = await call(demo, original, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const page = await call(demo, "/api/page-data?view=corpus");
  assert.equal(page.status, 200);
  assert.equal(
    (await call(demo, "/api/page-data?view=corpus", { method: "HEAD" })).status,
    200,
  );
  const data = await page.json();
  assert.equal(data.access.role, "reader");
  assert.equal(data.access.demo, true);
  assert.equal(Object.values(data.seeds)[0].data.files[0].path, "test.md");
  const administration = await call(
    demo,
    "/api/page-data?view=administration",
    { headers: adminHeaders },
  );
  assert.equal(administration.status, 200);
  assert.deepEqual((await administration.json()).seeds, {});

  for (const [method, path] of [
    ["GET", "/api/admin/status"],
    ["HEAD", "/api/export"],
    ["POST", "/api/session"],
    ["POST", "/api/admin/session"],
    ["DELETE", "/api/session"],
    ["POST", "/api/admin/corpus-sync"],
    ["POST", "/api/corpus-ingest/begin"],
    ["POST", "/api/corpus"],
  ]) {
    const refused = await call(demo, path, {
      method,
      headers: adminHeaders,
      ...(method === "POST"
        ? { body: JSON.stringify({ token: adminToken }) }
        : {}),
    });
    assert.equal(refused.status, 401, `${method} ${path}`);
    assert.equal(refused.headers.has("set-cookie"), false);
  }
});

test("portable Node rejects invalid configuration and an absent SQL endpoint", async (t) => {
  const dataDir = await temporary(t, "cahier-portable-invalid-");
  const options = { dataDir, source, adminToken, readerToken };
  await assert.rejects(
    startPortableNode({
      ...options,
      engine: "sqlite",
      env: { PORT: "0", PUBLIC_APP_ORIGIN: `${origin}/path` },
    }),
    /CAHIER_INVALID_PUBLIC_ORIGIN/,
  );
  await assert.rejects(
    startPortableNode({ ...options, engine: "mariadb", env: { PORT: "0" } }),
    /adresse de la base SQL/,
  );
});
