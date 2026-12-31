import assert from "node:assert/strict";
import test from "node:test";
import { portableCorpus } from "../../server/portable/corpus.ts";
import { createPortableNotes } from "../../server/portable/notes.ts";
import { portableReading } from "../../server/portable/reading.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";
import {
  engines,
  memoryBlobs,
  openEngine,
} from "../helpers/portable-engines.mjs";

const now = new Date("2030-07-01T10:00:00Z");
const utf16 = (text) => Buffer.from(`\ufeff${text}`, "utf16le");
const utf16be = (text) => utf16(text).swap16();
async function setup(t, driver, url, documents) {
  const db = openEngine(driver, url);
  t.after(() => db.close());
  const blobs = memoryBlobs();
  const source = {
    kind: "google-drive",
    identity: "portable-encoding",
    async inventory() {
      return Object.entries(documents).map(([path, body]) => ({
        id: path,
        path,
        mime: null,
        modifiedAt: null,
        revision: "1",
        bytes: body.length,
      }));
    },
    async open({ id }) {
      return new Response(documents[id]).body;
    },
  };
  await initializePortableSchema(db);
  const start = async () => {
    const corpus = portableCorpus(db, blobs, source, { clock: () => now });
    await corpus.initialize();
    const reading = portableReading(db, corpus);
    return {
      corpus,
      reading,
      async search(q) {
        const { files } = await reading.catalog(
          new URLSearchParams({ q, scope: "content" }),
        );
        return files.map(({ path }) => path).sort();
      },
      view: (path, mode) =>
        reading.file(
          new Request("https://example.test/", {
            headers: {
              "sec-fetch-dest": "iframe",
              "sec-fetch-site": "same-origin",
            },
          }),
          new URLSearchParams({ path, mode }),
        ),
      relations: (path) => reading.relations(new URLSearchParams({ path })),
    };
  };
  return { db, blobs, start };
}

async function settle(corpus) {
  for (let step = 0; step < 100; step++) if (!(await corpus.tick(now))) return;
  assert.fail("The portable corpus did not settle.");
}

for (const [driver, url] of engines) {
  const skip = driver !== "sqlite" && !url;
  test(
    `portable ${driver} publishes, finds and shows UTF-16 and control characters`,
    { skip },
    async (t) => {
      t.mock.method(console, "error", () => {});
      const documents = {
        "petit.txt": utf16("Comparaison singulière"),
        "grand.csv": utf16be("nom;valeur\nÉtalon;42\n"),
        "lien.md": utf16("# Étude\n[suite](petit.txt)\n"),
        "page.html": utf16(
          '<!doctype html><p>Atlas boréal</p><a href="petit.txt">suite</a>',
        ),
        "nul.txt": Buffer.from("Avant\0Après [suite](petit.txt)"),
        "saut.txt": Buffer.from("Première page\n\fDeuxième page"),
        "latin.txt": Buffer.from("Relevé côtier", "latin1"),
        "simple.txt": Buffer.from("Texte ordinaire"),
      };
      const { start } = await setup(t, driver, url, documents);
      const { corpus, reading, search, view, relations } = await start();
      const id = await corpus.queue(now);
      await settle(corpus);
      const run = await corpus.run(id);
      assert.equal(run.error_code, null);
      assert.equal(run.stage, "ready");
      await corpus.publish(now, id);

      assert.deepEqual(await search("singuliere"), ["petit.txt"]);
      assert.deepEqual(await search("etalon"), ["grand.csv"]);
      assert.deepEqual(await search("boreal"), ["page.html"]);
      assert.deepEqual(await search("etude"), ["lien.md"]);
      assert.deepEqual(await search("deuxieme"), ["saut.txt"]);
      assert.deepEqual(await search("ordinaire"), ["simple.txt"]);
      assert.deepEqual(
        (await relations("petit.txt")).incoming.map(({ path }) => path).sort(),
        ["lien.md", "nul.txt", "page.html"],
      );

      const preview = await view("petit.txt", "preview");
      assert.equal(preview.body, "Comparaison singulière");
      assert.equal(preview.encoding, "UTF-16LE");
      assert.deepEqual(await view("grand.csv", "text"), {
        body: "nom;valeur\nÉtalon;42\n",
      });
      assert.match(
        await (await view("page.html", "html")).text(),
        /Atlas boréal/,
      );
      assert.equal(
        (await view("saut.txt", "preview")).body,
        "Première page\n\nDeuxième page",
      );

      // Neither the damaged text nor the unknown encoding passes for complete.
      assert.equal((await reading.indexStatus()).partial, 2);
      for (const path of ["nul.txt", "latin.txt"]) {
        const damaged = await relations(path);
        assert.equal(damaged.partial, true);
        assert.deepEqual(damaged.coverage.outgoing, ["text-encoding"]);
      }
      const complete = await relations("petit.txt");
      assert.equal(complete.partial, false);
      assert.deepEqual(complete.coverage.outgoing, []);
      assert.deepEqual(complete.coverage.incoming, ["corpus-partial"]);
    },
  );

  test(
    `portable ${driver} reindexes contents that an earlier version misread`,
    { skip },
    async (t) => {
      const documents = {
        "ancien.txt": utf16("Comparaison singulière"),
        "page.html": utf16('<p>Atlas boréal</p><a href="ancien.txt">x</a>'),
        "latin.txt": Buffer.from("Relevé côtier", "latin1"),
        "simple.txt": Buffer.from("Texte ordinaire"),
        "perdu.txt": utf16("Original retiré"),
        "simple.html": utf16("<p>Page illisible</p>"),
      };
      const { db, blobs, start } = await setup(t, driver, url, documents);
      const first = await start();
      const id = await first.corpus.queue(now);
      await settle(first.corpus);
      await first.corpus.publish(now, id);
      const rows = new Map(
        (await first.corpus.rows(id)).map((row) => [row.path, row]),
      );
      // The rows an earlier version left, without the NUL PostgreSQL refuses.
      for (const [path, body] of Object.entries(documents)) {
        if (path === "simple.txt") continue;
        const { content_hash } = rows.get(path);
        await db.execute(
          "UPDATE cahier_search_bodies SET body=? WHERE content_hash=?",
          [new TextDecoder().decode(body).replaceAll("\0", " "), content_hash],
        );
        for (const table of ["cahier_search_terms", "cahier_links"])
          await db.execute(`DELETE FROM ${table} WHERE content_hash=?`, [
            content_hash,
          ]);
      }
      await db.execute("DELETE FROM cahier_search_partial");
      await db.execute(
        "UPDATE cahier_config SET value='' WHERE name='searchText'",
      );
      blobs.data.delete(rows.get("perdu.txt").storage_key);
      assert.deepEqual(await first.search("singuliere"), []);

      let reads = 0;
      let attempts = 0;
      let unavailable = true;
      const { open: read } = blobs;
      blobs.open = async (key, range) => {
        reads++;
        const silent = key === rows.get("simple.html").storage_key;
        if (silent) attempts++;
        if (
          silent ||
          (unavailable && key === rows.get("ancien.txt").storage_key)
        )
          throw new Error("Blob provider failure");
        return read(key, range);
      };
      const diagnostics = t.mock.method(console, "error", () => {});
      const { corpus, reading, search, relations } = await start();
      assert.equal(await corpus.pendingAt(now), now.toISOString());
      while (await corpus.tick(now));
      assert.equal(diagnostics.mock.callCount(), 2);
      assert.deepEqual(diagnostics.mock.calls[0].arguments, [
        "STORED_TEXT_REPAIR_FAILED",
      ]);
      // An original that cannot be read delays none of the others.
      assert.deepEqual(await search("boreal"), ["page.html"]);
      assert.deepEqual(await search("singuliere"), []);
      let retry = new Date(await corpus.pendingAt(now));
      assert.equal(retry - now, 10 * 60 * 1000);
      unavailable = false;
      while (await corpus.tick(retry));
      assert.deepEqual(await search("singuliere"), ["ancien.txt"]);
      // The one that does not answer is incomplete, then given up.
      assert.deepEqual((await relations("simple.html")).coverage.outgoing, [
        "text-encoding",
      ]);
      while (await corpus.pendingAt(retry)) {
        retry = new Date(await corpus.pendingAt(retry));
        while (await corpus.tick(retry));
      }
      assert.equal(attempts, 12);
      assert.ok(retry - now > 14 * 24 * 60 * 60 * 1000);
      const done = reads;

      assert.deepEqual(await search("singuliere"), ["ancien.txt"]);
      assert.deepEqual(await search("boreal"), ["page.html"]);
      assert.deepEqual(
        (await relations("ancien.txt")).incoming.map(({ path }) => path),
        ["page.html"],
      );
      assert.deepEqual((await relations("latin.txt")).coverage.outgoing, [
        "text-encoding",
      ]);
      assert.equal((await reading.indexStatus()).partial, 3);

      await (await start()).corpus.tick(retry);
      assert.equal(reads, done);
    },
  );

  test(
    `portable ${driver} notes read UTF-16 and repair earlier excerpts`,
    { skip },
    async (t) => {
      const db = openEngine(driver, url);
      t.after(() => db.close());
      const blobs = memoryBlobs();
      await initializePortableSchema(db);
      const notes = createPortableNotes(db, blobs);
      await notes.initialize();
      await notes.repair.initialize();
      assert.equal(await notes.repair.pendingAt(now), null);
      const note = {
        sourceKey: "dossier/releve.md",
        sourceRevision: "A",
        dataBase64: utf16("# Relevé\nComparaison singulière").toString(
          "base64",
        ),
      };
      const damaged = {
        sourceKey: "nul.txt",
        title: "Titre\0abîmé",
        content: "Avant\0Après",
      };
      // Its first letters are not UTF-8 and stay unreadable.
      const unknown = {
        sourceKey: "inconnu.txt",
        dataBase64: Buffer.from([0xcf, 0xf0, 0xe8, 0x20, 0x61]).toString(
          "base64",
        ),
      };
      assert.equal(
        (await notes.import([unknown, note, damaged], now)).added,
        3,
      );
      await notes.publish(now);
      const [found] = await notes.list({ q: "singuliere" });
      assert.equal(found.title, "Relevé");
      assert.equal(found.excerpt, "Comparaison singulière");
      assert.equal(
        (await notes.document(found.id)).body,
        "# Relevé\nComparaison singulière",
      );
      const [other] = await notes.list({ q: "apres" });
      assert.equal(other.title, "Titreabîmé");
      assert.equal(other.excerpt, "AvantAprès");

      // The row an earlier version left.
      await db.execute("UPDATE cahier_note_versions SET excerpt=? WHERE id=?", [
        "\ufffd\ufffd# R e l e v",
        found.revision_id,
      ]);
      await db.execute(
        "UPDATE cahier_note_search SET content=? WHERE revision_id=?",
        [Buffer.from("releve \ufffd\ufffdc o m p"), found.revision_id],
      );
      assert.deepEqual(await notes.list({ q: "singuliere" }), []);
      await db.execute(
        "UPDATE cahier_config SET value='' WHERE name='noteText'",
      );
      const opened = t.mock.method(blobs, "open");
      const restarted = createPortableNotes(db, blobs);
      await restarted.initialize();
      await restarted.repair.initialize();
      // Starting reads no original, and the repair reads each of them once.
      assert.equal(opened.mock.callCount(), 0);
      assert.equal(await restarted.repair.pendingAt(now), now.toISOString());
      while (await restarted.repair.step(now));
      assert.equal(await restarted.repair.pendingAt(now), null);
      assert.equal(opened.mock.callCount(), 2);
      const [repaired] = await restarted.list({ q: "singuliere" });
      assert.equal(repaired.excerpt, "Comparaison singulière");
      assert.equal(repaired.title, "Relevé");
    },
  );

  test(
    `portable ${driver} repairs earlier texts that kept U+0000`,
    { skip },
    async (t) => {
      const documents = {
        "nul.txt": Buffer.from("Avant\0Après"),
        "sans-marque.txt": Buffer.from("Boreal", "utf16le"),
        "simple.txt": Buffer.from("Texte ordinaire"),
      };
      const { db, blobs, start } = await setup(t, driver, url, documents);
      const first = await start();
      const id = await first.corpus.queue(now);
      await settle(first.corpus);
      await first.corpus.publish(now, id);
      const notes = createPortableNotes(db, blobs);
      await notes.initialize();
      await notes.import(
        [
          { sourceKey: "nul.txt", title: "Note", content: "Avant\0Après" },
          { sourceKey: "simple.txt", title: "Autre", content: "Ordinaire" },
        ],
        now,
      );
      await notes.publish(now);
      const [note] = await notes.list({ q: "avantapres" });

      // The rows an earlier version left. PostgreSQL refused such contents,
      // but stored the notes, whose search text is binary.
      const kept = driver !== "postgres";
      if (kept)
        for (const { path, content_hash } of await first.corpus.rows(id)) {
          await db.execute(
            "UPDATE cahier_search_bodies SET body=? WHERE content_hash=?",
            [documents[path].toString("utf8"), content_hash],
          );
          if (path !== "simple.txt")
            await db.execute(
              "DELETE FROM cahier_search_terms WHERE content_hash=?",
              [content_hash],
            );
        }
      await db.execute("DELETE FROM cahier_search_partial");
      await db.execute(
        "UPDATE cahier_note_search SET content=? WHERE revision_id=?",
        [Buffer.from("note avant\0apres nul.txt"), note.revision_id],
      );
      await db.execute(
        "UPDATE cahier_config SET value='' WHERE name IN ('searchText','noteText')",
      );
      assert.deepEqual(await notes.list({ q: "avantapres" }), []);

      const { corpus, reading, search } = await start();
      const opened = t.mock.method(blobs, "open");
      while (await corpus.tick(now));
      assert.equal(await corpus.pendingAt(now), null);
      assert.equal(opened.mock.callCount(), kept ? 2 : 0);
      if (kept) {
        assert.deepEqual(await search("avantapres"), ["nul.txt"]);
        assert.deepEqual(await search("boreal"), ["sans-marque.txt"]);
        assert.equal((await reading.indexStatus()).partial, 2);
      }
      assert.deepEqual(await search("ordinaire"), ["simple.txt"]);

      const restarted = createPortableNotes(db, blobs);
      await restarted.initialize();
      await restarted.repair.initialize();
      while (await restarted.repair.step(now));
      assert.equal(await restarted.repair.pendingAt(now), null);
      const found = await restarted.list({ q: "avantapres" });
      assert.deepEqual(
        found.map(({ id }) => id),
        [note.id],
      );
    },
  );
}

test("the portable runtime repairs earlier notes in the background", async (t) => {
  const db = openEngine("sqlite");
  t.after(() => db.close());
  const options = {
    db,
    blobs: memoryBlobs(),
    source: { kind: "directory", identity: "portable-encoding-runtime" },
    adminToken: "a".repeat(32),
    readerToken: "b".repeat(32),
    ingestToken: "c".repeat(32),
    publicOrigin: "https://cahier.example.test",
    clock: () => now,
  };
  const first = await createPortableRuntime(options);
  while (await first.tick());
  assert.equal(await first.pendingAt(), null);
  const notes = createPortableNotes(db, options.blobs);
  await notes.import(
    [
      {
        sourceKey: "releve.txt",
        dataBase64: utf16("Étalon boréal").toString("base64"),
      },
    ],
    now,
  );
  await db.execute("UPDATE cahier_note_versions SET excerpt=?", [
    "\ufffd\ufffdE t a l",
  ]);
  await db.execute("UPDATE cahier_config SET value='' WHERE name='noteText'");
  const runtime = await createPortableRuntime(options);
  assert.equal(await runtime.pendingAt(), now.toISOString());
  while (await runtime.tick());
  assert.equal(await runtime.pendingAt(), null);
  const [{ excerpt }] = await db.query(
    "SELECT excerpt FROM cahier_note_versions",
  );
  assert.equal(excerpt, "Étalon boréal");
});

test(
  "a table added by an update compares with those of an older MariaDB",
  { skip: !process.env.CAHIER_TEST_RUNTIME_MARIADB_URL },
  async (t) => {
    const db = openEngine(
      "mariadb",
      process.env.CAHIER_TEST_RUNTIME_MARIADB_URL,
    );
    t.after(() => db.close());
    // The default of a server that created the first tables.
    await initializePortableSchema({
      ...db,
      execute: (sql, args) =>
        db.execute(
          sql.replace(
            "CHARACTER SET utf8mb4",
            "CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci",
          ),
          args,
        ),
      query: async (sql, args) =>
        sql.startsWith("SHOW") ? [] : db.query(sql, args),
    });
    await db.execute("DROP TABLE cahier_search_partial");
    await initializePortableSchema(db);
    const corpus = portableCorpus(
      db,
      memoryBlobs(),
      { kind: "directory", identity: "portable-collation" },
      { clock: () => now },
    );
    await corpus.initialize();
    const status = await portableReading(db, corpus).indexStatus();
    assert.equal(status.partial, 0);
    const [{ Collation }] = (
      await db.query("SHOW FULL COLUMNS FROM cahier_search_partial")
    ).filter(({ Field }) => Field === "content_hash");
    assert.equal(Collation, "utf8mb4_general_ci");
  },
);

test("the repair searches the published versions once per batch", async (t) => {
  const documents = Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [
      `latin${i}.txt`,
      Buffer.from(`Relevé côtier ${i}`, "latin1"),
    ]),
  );
  const { db, start } = await setup(t, "sqlite", null, documents);
  const first = await start();
  await first.corpus.queue(now);
  await settle(first.corpus);
  await db.execute("UPDATE cahier_config SET value='' WHERE name='searchText'");
  const { corpus } = await start();
  const queries = t.mock.method(db, "query");
  await settle(corpus);
  assert.equal(await corpus.pendingAt(now), null);
  assert.equal(
    queries.mock.calls.filter(({ arguments: [sql] }) =>
      /FROM cahier_entries e JOIN cahier_corpus_objects/.test(sql),
    ).length,
    2,
  );
});

test("the repair reads another copy when one is deleted during a batch", async (t) => {
  const documents = Object.fromEntries(
    Array.from({ length: 4 }, (_, i) => [
      `releve${i}.txt`,
      utf16(`Comparaison singulière ${i}`),
    ]),
  );
  const { db, blobs, start } = await setup(t, "sqlite", null, documents);
  const { corpus, search } = await start();
  const id = await corpus.queue(now);
  await settle(corpus);
  await corpus.publish(now, id);
  const rows = await corpus.rows(id);
  await db.execute("UPDATE cahier_search_bodies SET body=?", [
    "\ufffd\ufffdC o m p",
  ]);
  await db.execute("DELETE FROM cahier_search_terms");
  await db.execute("UPDATE cahier_config SET value='' WHERE name='searchText'");
  assert.deepEqual(await search("singuliere"), []);
  // While the first original is read, new copies replace all of the others.
  const { open } = blobs;
  let replaced = false;
  blobs.open = async (key, range) => {
    if (!replaced) {
      replaced = true;
      for (const { storage_key } of rows) {
        if (storage_key === key) continue;
        const copy = `${storage_key}-copie`;
        blobs.data.set(copy, blobs.data.get(storage_key));
        blobs.data.delete(storage_key);
        await db.execute(
          "UPDATE cahier_corpus_objects SET storage_key=? WHERE storage_key=?",
          [copy, storage_key],
        );
        await db.execute(
          "UPDATE cahier_entries SET storage_key=? WHERE storage_key=?",
          [copy, storage_key],
        );
      }
    }
    return open(key, range);
  };
  while (await corpus.tick(now));
  assert.equal(await corpus.pendingAt(now), null);
  assert.equal((await search("singuliere")).length, 4);
  assert.equal(
    (await db.query("SELECT 1 FROM cahier_search_partial")).length,
    0,
  );
});

test("a slow repair batch leaves the rest to the next tick", async (t) => {
  const documents = Object.fromEntries(
    Array.from({ length: 4 }, (_, i) => [
      `releve${i}.txt`,
      Buffer.from(`Relevé ${i}`, "latin1"),
    ]),
  );
  const { db, blobs, start } = await setup(t, "sqlite", null, documents);
  const first = await start();
  await first.corpus.queue(now);
  await settle(first.corpus);
  await db.execute("UPDATE cahier_config SET value='' WHERE name='searchText'");
  const { corpus } = await start();
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const { open } = blobs;
  let reads = 0;
  blobs.open = (key, range) => {
    reads++;
    time += 3_000;
    return open(key, range);
  };
  assert.equal(await corpus.tick(now), true);
  assert.equal(reads, 2);
  while (await corpus.tick(now));
  assert.equal(reads, 4);
  assert.equal(await corpus.pendingAt(now), null);
});

test("the repair does not search again for originals that are gone", async (t) => {
  const documents = Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [
      `releve${i}.txt`,
      Buffer.from(`Relevé ${i}`, "latin1"),
    ]),
  );
  const { db, start } = await setup(t, "sqlite", null, documents);
  const first = await start();
  await first.corpus.queue(now);
  await settle(first.corpus);
  await db.execute("DELETE FROM cahier_corpus_objects");
  await db.execute("UPDATE cahier_config SET value='' WHERE name='searchText'");
  const { corpus } = await start();
  // A slow search does not use up the time left for the originals.
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const { query } = db;
  let searches = 0;
  db.query = (sql, values) => {
    if (/FROM cahier_entries e JOIN cahier_corpus_objects/.test(sql)) {
      searches++;
      time += 6_000;
    }
    return query.call(db, sql, values);
  };
  while (await corpus.tick(now));
  assert.equal(await corpus.pendingAt(now), null);
  assert.equal(searches, 1);
});

test("a database failure late in the repair is retried soon", async (t) => {
  const { db, start } = await setup(t, "sqlite", null, {
    "releve.txt": Buffer.from("Relevé", "latin1"),
  });
  const { corpus } = await start();
  await corpus.queue(now);
  await settle(corpus);
  await db.execute("UPDATE cahier_config SET value=? WHERE name='searchText'", [
    JSON.stringify({ after: "", until: "", pass: 10, skipped: false }),
  ]);
  t.mock.method(console, "error", () => {});
  const { query } = db;
  db.query = (sql, values) => {
    if (/content_hash>\?/.test(sql)) throw new Error("Database failure");
    return query.call(db, sql, values);
  };
  assert.equal(await corpus.tick(now), false);
  db.query = query;
  assert.equal(new Date(await corpus.pendingAt(now)) - now, 10 * 60 * 1000);
});
