import assert from "node:assert/strict";
import test from "node:test";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { portableCorpus } from "../../server/portable/corpus.ts";
import { portablePublications } from "../../server/portable/publications.ts";
import {
  initializePortableSchema,
  setSetting,
} from "../../server/portable/schema.ts";

test("portable journal persists grouped summaries and only backfills old releases once", async (t) => {
  const connection = openLocalSqlite();
  t.after(() => connection.close());
  const firstDate = "2030-07-01T18:00:00.000Z";
  const nextDate = "2030-07-02T18:00:00.000Z";
  let entryReads = 0;
  const track = (executor) => ({
    ...executor,
    query(sql, params) {
      if (sql.includes("cahier_entries")) entryReads++;
      return executor.query(sql, params);
    },
  });
  const db = {
    ...track(connection),
    transaction: (run) => connection.transaction((tx) => run(track(tx))),
  };
  await initializePortableSchema(db);

  async function snapshot({ id, base, created, stage, published, entries }) {
    await db.execute(
      "INSERT INTO cahier_runs(id,base_id,created_at,stage,published_at) VALUES (?,?,?,?,?)",
      [id, base, created, stage, published],
    );
    for (const [file, path, version] of entries)
      await db.execute(
        `INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash)
         VALUES (?,?,?,?,?,?,?,?)`,
        [id, file, path, path, "{}", "fixture", version, file],
      );
  }

  await snapshot({
    id: "legacy",
    base: null,
    created: firstDate,
    stage: "published",
    published: firstDate,
    entries: [
      ["move", "original.txt", 1],
      ["remove", "ancien.txt", 1],
    ],
  });
  await snapshot({
    id: "intermediate",
    base: "legacy",
    created: "2030-07-02T16:00:00.000Z",
    stage: "ready",
    published: null,
    entries: [
      ["move", "renomme.txt", 2],
      ["temp", "temporaire.txt", 1],
    ],
  });
  await snapshot({
    id: "release",
    base: "intermediate",
    created: "2030-07-02T17:00:00.000Z",
    stage: "ready",
    published: null,
    entries: [
      ["new", "ajout.txt", 1],
      ["move", "renomme.txt", 2],
    ],
  });
  await setSetting(db, "published", "legacy");
  await setSetting(db, "head", "release");
  const corpus = portableCorpus(
    db,
    {},
    { kind: "directory", identity: "journal" },
  );
  assert.equal((await corpus.publish(new Date(nextDate), "release")).files, 2);
  const saved = () =>
    db.query(
      "SELECT run_id,previous_id FROM cahier_corpus_publications ORDER BY run_id",
    );
  const byRun = ({ run_id, previous_id }) => [run_id, previous_id];
  assert.deepEqual((await saved()).map(byRun), [["release", "legacy"]]);

  const journal = portablePublications(db);
  const list = await journal.list();
  assert.deepEqual(
    list.map(({ id }) => id),
    ["release", "legacy"],
  );
  assert.deepEqual((await saved()).map(byRun), [
    ["legacy", null],
    ["release", "legacy"],
  ]);
  assert.deepEqual(
    list.map(({ files, added, updated, removed, preview }) => ({
      files,
      added,
      updated,
      removed,
      preview,
    })),
    [
      {
        files: 2,
        added: 1,
        updated: 1,
        removed: 1,
        preview: ["renomme.txt", "ajout.txt", "ancien.txt"],
      },
      {
        files: 2,
        added: 2,
        updated: 0,
        removed: 0,
        preview: ["original.txt", "ancien.txt"],
      },
    ],
  );

  entryReads = 0;
  const restarted = portablePublications(db);
  assert.deepEqual(await restarted.list(), list);
  assert.deepEqual(await restarted.list("legacy"), [list[1]]);
  assert.deepEqual(await restarted.list("intermediate"), []);
  assert.equal(entryReads, 0);

  const details = await restarted.details("release", 1);
  assert.equal(details.total, 3);
  assert.deepEqual(
    details.items.map(({ kind, path }) => [kind, path]),
    [
      ["added", "ajout.txt"],
      ["removed", "ancien.txt"],
    ],
  );
  assert.match(details.items[1].href, /snapshot=legacy$/);
  assert.deepEqual(await restarted.details("release", 1e30), {
    items: [],
    total: 3,
  });
});
