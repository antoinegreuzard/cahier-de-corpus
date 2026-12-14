import assert from "node:assert/strict";
import test from "node:test";
import { createCorpus } from "../../server/corpus.ts";
import { openStore } from "../../server/store.ts";
import { createCorpusR2Priority } from "../../worker/corpus-r2-priority.ts";

const digest = (digit) => digit.repeat(64);
const key = (digit) => `sha256/${digest(digit)}`;

test("published R2 priority seeks and wraps independently of older releases", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const { db } = store;
  createCorpus(store);
  db.exec(`
    CREATE TABLE corpus_blobs (key TEXT PRIMARY KEY,bytes INTEGER NOT NULL);
    CREATE TABLE corpus_r2_objects (key TEXT PRIMARY KEY,bytes INTEGER NOT NULL);
    CREATE INDEX corpus_r2_release_blobs ON corpus_entries(run_id,sha256) WHERE sha256 IS NOT NULL;
    INSERT INTO corpus_runs (id,manifest_hash,state,created_at)
      VALUES ('history','history','published','2026-01-01'),('visible','visible','published','2026-01-02');
  `);
  const entry = db.prepare(`INSERT INTO corpus_entries
    (run_id,library_id,path,metadata,fingerprint,sha256)
    VALUES (?,?,?,?,?,?)`);
  for (const [run, path, hash, bytes] of [
    ["history", "Documents/old.txt", "a", 2],
    ["visible", "archive.zip", "0", 1],
    ["visible", "Documents/guide.txt", "b", 2],
    ["visible", "Documents/03.zip", "c", 3],
    ["visible", "Documents/04.zip", "c", 3],
    ["visible", "Documents/mirrored.txt", "d", 5],
    ["visible", "Documents/conflict-a.txt", "e", 4],
    ["visible", "Documents/conflict-b.txt", "e", 5],
    ["visible", "Documents/pruned.txt", "f", 6],
  ])
    entry.run(run, path, path, JSON.stringify({ bytes }), path, digest(hash));
  const local = db.prepare("INSERT INTO corpus_blobs VALUES (?,?)");
  for (const [hash, bytes] of [
    ["0", 1],
    ["a", 2],
    ["b", 2],
    ["c", 3],
    ["d", 5],
    ["e", 4],
    ["f", 6],
  ])
    local.run(key(hash), bytes);
  const verified = db.prepare("INSERT INTO corpus_r2_objects VALUES (?,?)");
  verified.run(key("d"), 5);
  db.prepare("INSERT INTO corpus_pruned_content VALUES (?,?,?)").run(
    digest("f"),
    "2026-01-02",
    6,
  );
  store.setSetting("corpusR2MigrationCursor", key("a"));

  const priority = createCorpusR2Priority(store);
  assert.deepEqual(
    { ...priority.inventory("visible") },
    {
      contents: 4,
      verified: 1,
      remaining: 3,
      unavailable: 1,
      bytesToCopy: 5,
    },
  );
  assert.equal(priority.candidate("visible")?.key, key("b"));
  db.transaction(() => {
    verified.run(key("c"), 3);
    priority.remember("visible", key("c"));
  });

  const restarted = createCorpusR2Priority(store);
  assert.equal(restarted.candidate("visible")?.key, key("b"));
  assert.equal(restarted.candidate("history")?.key, key("a"));
  assert.equal(store.getSetting("corpusR2MigrationCursor"), key("a"));
  verified.run(key("b"), 2);
  assert.equal(restarted.candidate("visible"), undefined);
  assert.deepEqual(
    { ...restarted.inventory("visible") },
    {
      contents: 4,
      verified: 3,
      remaining: 1,
      unavailable: 1,
      bytesToCopy: 0,
    },
  );
});
