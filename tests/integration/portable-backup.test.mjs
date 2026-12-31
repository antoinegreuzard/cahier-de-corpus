import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { directorySource } from "../../server/corpus-sources/directory.ts";
import { backupPortable } from "../../server/portable/backup.ts";
import { privateFileBlobs } from "../../server/portable/node.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { openStore } from "../../server/store.ts";

const origin = "https://cahier.example.test";
const adminToken = "local-fixture-backup-admin-token-0001";
const readerToken = "local-fixture-backup-reader-token-001";

async function open(sourceDir, dataDir) {
  const db = openLocalSqlite(join(dataDir, "cahier.sqlite"));
  const runtime = await createPortableRuntime({
    db,
    source: directorySource(sourceDir, dataDir),
    blobs: privateFileBlobs(join(dataDir, "originaux")),
    publicOrigin: origin,
    adminToken,
    readerToken,
  });
  const call = (path, body) =>
    runtime.fetch(
      new Request(new URL(path, origin), {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      }),
    );
  return { db, runtime, call };
}

async function instance(t) {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-backup-"));
  const sourceDir = join(root, "source");
  const dataDir = join(root, "data");
  await mkdir(sourceDir);
  await mkdir(dataDir);
  await writeFile(join(sourceDir, "corpus.md"), "# Corpus fictif");
  const live = await open(sourceDir, dataDir);
  t.after(async () => {
    await live.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await live.call("/api/admin/corpus-sync", {});
  while (await live.runtime.tick());
  const { corpusPending } = await (await live.call("/api/admin/status")).json();
  if (corpusPending)
    await live.call("/api/admin/publish", { corpusRunId: corpusPending.runId });
  await live.call("/api/admin/import", {
    documents: [
      { sourceKey: "note.md", filename: "note.md", content: "# Note fictive" },
    ],
  });
  await live.call("/api/admin/publish", {});
  return { root, sourceDir, dataDir, live };
}

const cli = (dataDir, target, env = {}) => [
  process.execPath,
  ["scripts/backup.ts", target],
  {
    cwd: new URL("../..", import.meta.url),
    env: { ...process.env, DATA_DIR: dataDir, ...env },
    encoding: "utf8",
  },
];

test("a running portable instance is backed up and restored with its originals", async (t) => {
  const { root, sourceDir, dataDir } = await instance(t);
  const target = join(root, "sauvegardes");
  assert.match(execFileSync(...cli(dataDir, target)), /base et 2 originaux/);
  const [name] = await readdir(target);
  assert.deepEqual((await readdir(join(target, name))).sort(), [
    "cahier.sqlite",
    "originaux",
  ]);

  const restoredDir = join(root, "restauration");
  await cp(join(target, name), restoredDir, { recursive: true });
  const restored = await open(sourceDir, restoredDir);
  t.after(() => restored.db.close());
  const [note] = await (await restored.call("/api/documents")).json();
  const original = await restored.call(`/api/documents/${note.id}/download/1`);
  assert.equal(await original.text(), "# Note fictive");
  const file = await restored.call(
    "/api/corpus/file?path=corpus.md&mode=download",
  );
  assert.equal(await file.text(), "# Corpus fictif");
});

test("cleanup between the database and the originals triggers a new database copy", async (t) => {
  const { root, dataDir, live } = await instance(t);
  const destination = join(root, "copie");
  let passes = 0;
  const result = await backupPortable(dataDir, destination, async () => {
    if (++passes > 1) return;
    const [{ storage_key: key }] = await live.db.query(
      "SELECT storage_key FROM cahier_corpus_objects WHERE state='ready'",
    );
    await live.db.execute(
      "DELETE FROM cahier_corpus_objects WHERE storage_key=?",
      [key],
    );
    await unlink(join(dataDir, "originaux", key));
  });
  assert.equal(passes, 2);
  assert.equal(result.files, 1);
  const db = new DatabaseSync(join(destination, "cahier.sqlite"));
  t.after(() => db.close());
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM cahier_corpus_objects").get().n,
    0,
  );
});

test("a missing original fails the backup and leaves no partial copy", async (t) => {
  const { root, dataDir } = await instance(t);
  await rm(join(dataDir, "originaux", "notes"), { recursive: true });
  const target = join(root, "sauvegardes");
  const result = spawnSync(...cli(dataDir, target));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /1 original\(aux\) introuvable/);
  assert.deepEqual(await readdir(target), []);
});

test("the command refuses to choose between two databases", async (t) => {
  const { root, dataDir } = await instance(t);
  const archive = join(dataDir, "archive.sqlite");
  openStore(archive).close();
  const target = join(root, "sauvegardes");
  const refused = spawnSync(...cli(dataDir, target));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Deux profils ont des données/);
  // The originals alone show that the portable database is elsewhere.
  await rename(join(dataDir, "cahier.sqlite"), join(root, "ailleurs.sqlite"));
  assert.match(spawnSync(...cli(dataDir, target)).stderr, /Deux profils/);
  await assert.rejects(readdir(target), { code: "ENOENT" });
  await rename(join(root, "ailleurs.sqlite"), join(dataDir, "cahier.sqlite"));

  for (const suffix of ["", "-wal", "-shm"])
    await rm(archive + suffix, { force: true });
  assert.match(execFileSync(...cli(dataDir, target)), /base et 2 originaux/);
});

test("the command refuses an external database and an empty directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-backup-refus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const external = spawnSync(
    ...cli(root, join(root, "copie"), { CAHIER_DATABASE_ENGINE: "postgres" }),
  );
  assert.equal(external.status, 1);
  assert.match(external.stderr, /outils du moteur/);
  const empty = spawnSync(...cli(root, join(root, "copie")));
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Base de données introuvable/);
});
