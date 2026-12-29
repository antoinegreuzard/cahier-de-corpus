import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { profileContract } from "../helpers/profile-contract.mjs";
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
  const server = createApp({ store, token: admin, viewerToken: reader }).listen(
    0,
    "127.0.0.1",
  );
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
  const origin = "https://cahier.example.test";
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    source: configuredCorpusSource({
      CORPUS_SOURCE: "directory",
      CORPUS_SOURCE_DIR: root,
    }),
    publicOrigin: origin,
    adminToken: admin,
    readerToken: reader,
  });
  await profileContract(
    (path, init) => runtime.fetch(new Request(origin + path, init)),
    { admin, reader },
  );
});
