import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  contractFiles,
  profileContract,
} from "../helpers/profile-contract.mjs";
import { readingFixture } from "../helpers/reading-fixture.mjs";
import { createApp } from "../../server/app.ts";
import { configuredCorpusSource } from "../../server/corpus-sources/index.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { privateFileBlobs } from "../../server/portable/node.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import { openStore } from "../../server/store.ts";

const admin = "a".repeat(32);
const reader = "b".repeat(32);

test("contrat commun des profils : backend Node historique", async (t) => {
  const store = openStore();
  const corpusAccess = readingFixture(store);
  await corpusAccess.publish(contractFiles);
  const server = createApp({
    store,
    token: admin,
    viewerToken: reader,
    corpusAccess,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  await profileContract((path, init) => fetch(base + path, init), {
    admin,
    reader,
  });
});

test("contrat commun des profils : backend portable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-parity-"));
  const db = openLocalSqlite();
  t.after(async () => {
    await db.close();
    await rm(root, { recursive: true, force: true });
  });
  const corpus = join(root, "corpus");
  for (const [path, body] of contractFiles) {
    const location = join(corpus, path);
    await mkdir(dirname(location), { recursive: true });
    await writeFile(location, body);
  }
  const origin = "https://cahier.example.test";
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    source: configuredCorpusSource({
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_DIR: corpus,
    }),
    publicOrigin: origin,
    // After 20:00 in Paris, the daily publication would run before the test's.
    clock: () => new Date("2026-10-27T10:00:00Z"),
    adminToken: admin,
    readerToken: reader,
  });
  const request = (path, init) =>
    runtime.fetch(new Request(origin + path, init));
  const adminRequest = async (path, init) => {
    const response = await request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${admin}`,
        "content-type": "application/json",
        origin,
      },
    });
    assert.ok(response.ok, `${path} ${response.status}`);
    return response.json();
  };
  await adminRequest("/api/admin/corpus-sync", { method: "POST" });
  for (let step = 0; step < 20 && (await runtime.tick()); step++);
  const { corpusPending } = await adminRequest("/api/admin/status");
  await adminRequest("/api/admin/publish", {
    method: "POST",
    body: JSON.stringify({ corpusRunId: corpusPending.runId }),
  });
  await profileContract(request, { admin, reader });
});
