import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  collectorPartBytes,
  portableCorpus,
} from "../../server/portable/corpus.ts";
import { portableReading } from "../../server/portable/reading.ts";
import {
  initializePortableSchema,
  insertManyRows,
} from "../../server/portable/schema.ts";
import { storeIndex, storeTerms } from "../../server/portable/search-index.ts";
import {
  engines,
  memoryBlobs,
  openEngine,
} from "../helpers/portable-engines.mjs";

const digest = (body) => createHash("sha256").update(body).digest("hex");
const words = (count) =>
  Array.from({ length: count }, (_, i) => i.toString(36).padStart(4, "0")).join(
    " ",
  );

async function setup(t, driver, url, { fileLimit, collector = false } = {}) {
  const engine = openEngine(driver, url);
  t.after(() => engine.close());
  await initializePortableSchema(engine);
  const state = {
    now: new Date("2030-07-01T08:00:00Z"),
    files: new Map(),
    downloads: 0,
    // Lets a test act before a statement, within its transaction if any.
    before: async () => {},
    longest: 0,
    largest: 0,
  };
  async function answer(executor, sql, args) {
    const rows = await executor.query(sql, args);
    state.largest = Math.max(state.largest, JSON.stringify(rows).length);
    return rows;
  }
  const db = {
    ...engine,
    query: (sql, args) => answer(engine, sql, args),
    async execute(sql, args) {
      await state.before(sql, engine);
      return engine.execute(sql, args);
    },
    transaction: (run) =>
      engine.transaction((tx) => {
        let statements = 0;
        const count = () =>
          (state.longest = Math.max(state.longest, ++statements));
        return run({
          query(sql, args) {
            count();
            return answer(tx, sql, args);
          },
          async execute(sql, args) {
            count();
            await state.before(sql, tx);
            return tx.execute(sql, args);
          },
        });
      }),
  };
  const blobs = memoryBlobs();
  const inventory = () =>
    [...state.files].map(([path, { body, revision = "1", bytes }]) => ({
      id: path,
      path,
      mime: null,
      modifiedAt: null,
      revision,
      bytes: bytes ?? Buffer.byteLength(body),
    }));
  const corpus = portableCorpus(
    db,
    blobs,
    collector
      ? { kind: "directory", identity: "portable-sync" }
      : {
          kind: "google-drive",
          identity: "portable-sync",
          inventory: async () => inventory(),
          async open({ id }) {
            state.downloads++;
            return new Response(state.files.get(id).body).body;
          },
        },
    { fileLimit, clock: () => state.now },
  );
  await corpus.initialize();
  async function settle() {
    for (let step = 0; step < 200; step++)
      if (!(await corpus.tick(state.now))) return;
    assert.fail("The portable corpus did not settle.");
  }
  async function send() {
    const files = inventory();
    const { runId, missing } = await corpus.collectorBegin(files, state.now);
    for (const { id, fileId } of missing) {
      const body = Buffer.from(state.files.get(id).body);
      for (let part = 0; part * collectorPartBytes < body.length; part++) {
        const chunk = body.subarray(
          part * collectorPartBytes,
          (part + 1) * collectorPartBytes,
        );
        await corpus.collectorPart(runId, fileId, part, digest(chunk), chunk);
      }
    }
    await corpus.collectorFinish(runId, files);
    return runId;
  }
  /** Synchronizes, publishes and returns the version. */
  async function sync() {
    state.now = new Date(state.now.getTime() + 1000);
    const id = collector ? await send() : await corpus.queue(state.now);
    await settle();
    const run = await corpus.run(id);
    assert.equal(run.error_code, null);
    assert.equal(run.stage, "ready");
    await corpus.publish(state.now, id);
    await settle();
    return id;
  }
  const keys = async (id) =>
    (await corpus.rows(id)).map(({ storage_key }) => storage_key);
  return { db, blobs, state, corpus, settle, inventory, send, sync, keys };
}

for (const [driver, url] of engines) {
  const skip = driver !== "sqlite" && !url;

  test(
    `portable ${driver} stores an unchanged content once`,
    { skip },
    async (t) => {
      const { blobs, state, corpus, sync, keys } = await setup(t, driver, url, {
        fileLimit: 12,
      });
      state.files.set("a.txt", { body: "aaaa" });
      state.files.set("b.txt", { body: "bbbb" });
      const first = await sync();
      const stored = await keys(first);
      for (const file of state.files.values()) file.revision = "2";
      const second = await sync();
      assert.notEqual(second, first);
      assert.deepEqual(await keys(second), stored);
      assert.deepEqual(
        (await corpus.rows(second)).map(({ version_no }) => Number(version_no)),
        [1, 1],
      );
      assert.deepEqual([...blobs.data.keys()].sort(), [...stored].sort());
      const storage = await corpus.storage.status();
      assert.equal(storage.storedBytes, 8);
      assert.equal(storage.reservedBytes, 0);
    },
  );

  test(
    `portable ${driver} finds the original of an earlier version again`,
    { skip },
    async (t) => {
      const { blobs, state, corpus, sync, keys } = await setup(t, driver, url);
      const versions = [];
      for (const [index, body] of ["aaaa", "AAAA", "aaaa"].entries()) {
        state.files.set("a.txt", { body, revision: String(index) });
        versions.push(await sync());
      }
      const [first, second, last] = await Promise.all(versions.map(keys));
      assert.notDeepEqual(first, second);
      assert.deepEqual(last, first);
      assert.equal(blobs.data.size, 2);
      const [{ version_no }] = await corpus.rows(versions[2]);
      assert.equal(Number(version_no), 3);
    },
  );

  test(
    `portable ${driver} publishes a version after one that failed`,
    { skip },
    async (t) => {
      const { db, state, corpus, settle } = await setup(t, driver, url);
      const versions = [];
      for (const revision of ["1", "2", "3"]) {
        state.now = new Date(state.now.getTime() + 1000);
        state.files.set("a.txt", { body: revision, revision });
        versions.push(await corpus.queue(state.now));
        await settle();
        // The database failed just after this version became ready.
        if (revision === "2")
          await db.execute(
            "UPDATE cahier_runs SET stage='failed' WHERE id=? AND stage='ready'",
            [versions.at(-1)],
          );
      }
      const at = new Date("2030-07-01T19:00:00Z");
      assert.equal((await corpus.publish(at)).runId, versions[2]);
      assert.equal(await corpus.publish(at), null);
      assert.deepEqual(
        await Promise.all(
          versions.map(async (id) => (await corpus.run(id)).stage),
        ),
        ["published", "failed", "published"],
      );
    },
  );

  test(
    `portable ${driver} publishes only the chosen version and those before it`,
    { skip },
    async (t) => {
      for (const scheduled of [false, true]) {
        const { state, corpus, settle } = await setup(t, driver, url);
        const ready = [];
        for (const revision of ["1", "2"]) {
          state.now = new Date(state.now.getTime() + 1000);
          state.files.set("a.txt", { body: revision, revision });
          ready.push(await corpus.queue(state.now));
          await settle();
          assert.equal((await corpus.run(ready.at(-1))).stage, "ready");
        }
        const at = new Date("2030-07-01T19:00:00Z");
        const late = `late${scheduled}`;
        let added = false;
        state.before = async (sql, tx) => {
          if (added || !/SET stage='published'/.test(sql)) return;
          added = true;
          // Another instance finishes the following version at this moment.
          await tx.execute(
            "INSERT INTO cahier_runs(id,base_id,stage,created_at,release_at) VALUES (?,?,'ready',?,?)",
            [late, ready[1], at.toISOString(), at.toISOString()],
          );
        };
        const published = await corpus.publish(
          at,
          scheduled ? undefined : ready[1],
        );
        assert.equal(added, true);
        assert.equal(published.runId, ready[1]);
        assert.deepEqual(
          await Promise.all(
            [...ready, late].map(async (id) => (await corpus.run(id)).stage),
          ),
          ["published", "published", "ready"],
        );
      }
    },
  );

  test(
    `portable ${driver} indexes many terms while readers open files`,
    { skip, timeout: 60_000 },
    async (t) => {
      const { db, state, corpus, sync, keys } = await setup(t, driver, url);
      const reading = portableReading(db, corpus);
      state.files.set("lu.txt", { body: "lecture" });
      const [key] = await keys(await sync());
      state.files.set("termes.txt", { body: words(38_000) });
      state.longest = 0;
      let done = false;
      let opened = 0;
      const reader = (async () => {
        while (!done) {
          const stream = await corpus.storage.open(key);
          assert.equal(await new Response(stream).text(), "lecture");
          opened++;
          await delay(500);
        }
      })();
      try {
        await sync();
      } finally {
        done = true;
        await reader;
      }
      assert.ok(opened > 0);
      assert.ok(
        state.longest < 60,
        `A transaction ran ${state.longest} statements.`,
      );
      const found = async (q) =>
        (
          await reading.catalog(new URLSearchParams({ q, scope: "content" }))
        ).files.map(({ path }) => path);
      assert.deepEqual(await found("0000"), ["termes.txt"]);
      assert.deepEqual(
        await found(`${(37_999).toString(36).padStart(4, "0")} 0010`),
        ["termes.txt"],
      );
      assert.deepEqual(await found("lecture"), ["lu.txt"]);
    },
  );

  test(
    `portable ${driver} resumes an interrupted index`,
    { skip },
    async (t) => {
      const { db, state, corpus, sync } = await setup(t, driver, url);
      const reading = portableReading(db, corpus);
      state.files.set("termes.md", { body: `${words(3000)} [a](b.md)` });
      let batches = 0;
      state.before = async (sql) => {
        if (/INTO cahier_search_terms/.test(sql) && ++batches === 2)
          throw new Error("Database failure");
      };
      const id = await corpus.queue(state.now);
      while (await corpus.tick(state.now));
      const waiting = await corpus.run(id);
      assert.equal(waiting.error_code, "CORPUS_SOURCE_SYNC_FAILED");
      assert.equal(waiting.stage, "staging");
      assert.deepEqual(
        await db.query("SELECT content_hash FROM cahier_search_bodies"),
        [],
      );
      state.now = new Date(waiting.claim_until);
      while (await corpus.tick(state.now));
      await corpus.publish(state.now, id);
      const [terms] = await db.query(
        "SELECT COUNT(*) total FROM cahier_search_terms",
      );
      assert.equal(Number(terms.total), 3000 + 3);
      assert.equal(
        (await reading.relations(new URLSearchParams({ path: "termes.md" })))
          .outgoing.length,
        1,
      );
      state.files.set("autre.txt", { body: "autre" });
      await sync();
    },
  );

  test(
    `portable ${driver} opens a large inventory while others write`,
    { skip },
    async (t) => {
      const { db, state, corpus } = await setup(t, driver, url, {
        collector: true,
      });
      const files = Array.from({ length: 20_000 }, (_, i) => ({
        id: `fichier "${i}" \u{1f4c4}`,
        path: `dossier ${i % 200}/sous-dossier/e\u0301tude fictive nume\u0301ro ${i}.txt`,
        revision: "1",
        modifiedAt: i % 2 ? "2030-01-01T00:00:00.000Z" : null,
        mime: null,
        bytes: 100,
      }));
      // libSQL ends a transaction of more than 5 seconds that keeps another
      // writer waiting.
      async function begin(input) {
        let open = true;
        const opened = corpus
          .collectorBegin(input, state.now)
          .finally(() => (open = false));
        const others = (async () => {
          while (open) {
            await db.execute("UPDATE cahier_rate SET hits=hits+1");
            await delay(20);
          }
        })();
        const [result] = await Promise.allSettled([opened, others]);
        await others;
        if (result.status === "rejected") throw result.reason;
        return result.value;
      }
      await db.execute(
        "INSERT INTO cahier_rate(bucket,hits,expires_at) VALUES ('autre',0,'2030')",
      );

      // An interrupted opening leaves nothing behind and can run again.
      let batches = 0;
      state.before = async (sql) => {
        if (/INTO cahier_entries/.test(sql) && ++batches === 3)
          throw new Error("Database failure");
      };
      await assert.rejects(begin(files), /Database failure/);
      for (const table of ["cahier_runs", "cahier_entries"])
        assert.deepEqual(await db.query(`SELECT * FROM ${table} LIMIT 1`), []);

      state.longest = 0;
      const first = await begin(files);
      assert.ok(state.longest <= 120, `${state.longest} statements.`);
      assert.equal(first.ready, false);
      assert.deepEqual(
        first.missing.map(({ id }) => id).sort(),
        files.map(({ id }) => id).sort(),
      );
      const [{ fileId }] = first.missing.filter(({ id }) => id === files[7].id);
      const [stored] = await db.query(
        "SELECT * FROM cahier_entries WHERE run_id=? AND file_id=?",
        [first.runId, fileId],
      );
      assert.equal(stored.path, files[7].path.normalize("NFC"));
      assert.equal(stored.path_hash, digest(stored.path));
      assert.deepEqual(JSON.parse(stored.metadata), files[7]);
      assert.equal(stored.fingerprint, digest(stored.metadata));
      assert.equal(stored.version_no, 0);
      for (const column of ["content_hash", "storage_key", "byte_count"])
        assert.equal(stored[column], null);
      assert.deepEqual(await begin(files), first);

      // The next version keeps what the previous one holds.
      await db.execute(
        "UPDATE cahier_entries SET version_no=3,content_hash=fingerprint,storage_key=file_id,byte_count=100 WHERE run_id=?",
        [first.runId],
      );
      await db.execute("UPDATE cahier_runs SET stage='ready' WHERE id=?", [
        first.runId,
      ]);
      await db.execute("UPDATE cahier_config SET value=? WHERE name='head'", [
        first.runId,
      ]);
      state.longest = 0;
      const second = await begin(
        files.map((file, i) => (i === 7 ? { ...file, revision: "2" } : file)),
      );
      assert.ok(state.longest <= 120, `${state.longest} statements.`);
      assert.notEqual(second.runId, first.runId);
      assert.deepEqual(second.missing, [
        { id: files[7].id, fileId, nextPart: 0 },
      ]);
      const [kept] = await db.query(
        `SELECT COUNT(*) total FROM cahier_entries WHERE run_id=? AND version_no=3
         AND content_hash=fingerprint AND storage_key=file_id AND byte_count=100`,
        [second.runId],
      );
      assert.equal(Number(kept.total), files.length - 1);
    },
  );

  test(
    `portable ${driver} completes and reads a large corpus`,
    { skip },
    async (t) => {
      const { db, state, corpus } = await setup(t, driver, url, {
        collector: true,
      });
      const reading = portableReading(db, corpus);
      const files = Array.from({ length: 20_000 }, (_, i) => ({
        id: `fichier-${i}`,
        path: `dossier ${i % 200}/un sous-dossier au nom fictif assez long/document fictif ${i}.txt`,
        revision: "1",
        modifiedAt: "2030-01-01T00:00:00.000Z",
        mime: "text/plain",
        bytes: i ? 0 : 1,
      }));
      const { runId, missing } = await corpus.collectorBegin(files, state.now);
      await assert.rejects(
        corpus.collectorFinish(runId, files),
        /CORPUS_INCOMPLETE/,
      );
      const { fileId } = missing.find(({ id }) => id === "fichier-0");
      const body = Buffer.from("x");
      await corpus.collectorPart(runId, fileId, 0, digest(body), body);
      await corpus.collectorFinish(runId, files);
      assert.equal((await corpus.run(runId)).stage, "sealing");

      // Receiving each file is not the subject here.
      await db.execute(
        "UPDATE cahier_entries SET version_no=1,content_hash=fingerprint,storage_key=file_id,byte_count=1 WHERE run_id=?",
        [runId],
      );
      await db.execute(
        "UPDATE cahier_runs SET stage='published',published_at=? WHERE id=?",
        [state.now.toISOString(), runId],
      );
      await db.execute(
        "UPDATE cahier_config SET value=? WHERE name='published'",
        [runId],
      );
      const stored = await corpus.rows(runId);
      assert.deepEqual(
        stored.map(({ path }) => path).sort(),
        files.map(({ path }) => path).sort(),
      );
      assert.equal(await corpus.fileCount(runId), files.length);
      const found = await reading.catalog(
        new URLSearchParams({ q: "fictif 19999.txt" }),
      );
      assert.equal(found.corpusTotal, files.length);
      assert.deepEqual(
        found.files.map(({ path }) => path),
        [files.find(({ id }) => id === "fichier-19999").path],
      );
      // libSQL refuses a larger answer.
      assert.ok(state.largest < 10_000_000, `${state.largest} characters.`);
    },
  );

  test(
    `portable ${driver} resolves many linked folders`,
    { skip },
    async (t) => {
      const { db, state, corpus, sync } = await setup(t, driver, url);
      const reading = portableReading(db, corpus);
      const folders = Array.from({ length: 35 }, (_, i) => `dossier-${i}/`);
      for (const folder of folders)
        state.files.set(`${folder}piece.bin`, { body: "x" });
      state.files.set("index.md", {
        body: ["./", ...folders, "absent/"]
          .map((folder) => `[lien](${folder})`)
          .join("\n"),
      });
      await sync();
      const { outgoing } = await reading.relations(
        new URLSearchParams({ path: "index.md" }),
      );
      assert.deepEqual(
        outgoing
          .map(({ path, state }) => [path, state])
          .sort(([a], [b]) => (a < b ? -1 : 1)),
        [
          ["", "available"],
          ["absent/", "missing"],
          ...folders.sort().map((folder) => [folder, "available"]),
        ],
      );
    },
  );
}

test("an unchanged original keeps the earlier versions when space is short", async (t) => {
  const { blobs, state, corpus, sync, keys } = await setup(t, "sqlite", null, {
    fileLimit: 9,
  });
  state.files.set("a.txt", { body: "1111" });
  const first = await sync();
  state.files.set("a.txt", { body: "2222", revision: "2" });
  const second = await sync();
  state.files.set("a.txt", { body: "2222", revision: "3" });
  const third = await sync();
  assert.deepEqual(await keys(third), await keys(second));
  assert.deepEqual(
    [...blobs.data.keys()].sort(),
    [...(await keys(first)), ...(await keys(second))].sort(),
  );
  assert.equal((await corpus.storage.status()).totalPruned.contents, 0);

  // Content that did change still makes room for itself.
  state.files.set("a.txt", { body: "4444", revision: "4" });
  const fourth = await sync();
  assert.deepEqual(
    [...blobs.data.keys()].sort(),
    [...(await keys(second)), ...(await keys(fourth))].sort(),
  );
});

// SQLite also runs the statements written for PostgreSQL.
for (const [driver, url, dialect] of [
  ...engines,
  ["sqlite", null, "postgres"],
]) {
  const skip = driver !== "sqlite" && !url;
  test(
    `portable ${driver}${dialect ? ` (${dialect} statements)` : ""} replaces the terms of an earlier reading`,
    { skip },
    async (t) => {
      const { db } = await setup(t, driver, url);
      const statements = new Set();
      const counted = {
        ...db,
        dialect: dialect || db.dialect,
        execute(sql, args) {
          statements.add(sql);
          return db.execute(sql, args);
        },
      };
      const store = async (text) => {
        const index = { text, links: [], damaged: false };
        await storeTerms(counted, "contenu", 0, index);
        await db.transaction((tx) => storeIndex(tx, "contenu", 0, index));
      };
      const stored = async () =>
        (
          await db.query(
            "SELECT term_hash FROM cahier_search_terms ORDER BY term_hash",
          )
        ).map(({ term_hash }) => term_hash);
      await store(words(1500));
      assert.equal((await stored()).length, 1500);
      await store("0000 nouveau");
      assert.deepEqual(
        await stored(),
        [digest("0000"), digest("nouveau")].sort(),
      );
      // MariaDB connections keep each distinct statement.
      for (let count = 3; count < 300; count += 7) await store(words(count));
      assert.ok(statements.size <= 24, `${statements.size} statements.`);
    },
  );
}

for (const [driver, url, dialect] of [
  ...engines,
  ["sqlite", null, "postgres"],
]) {
  const skip = driver !== "sqlite" && !url;
  test(
    `portable ${driver}${dialect ? ` (${dialect} statements)` : ""} inserts any number of rows with few statements`,
    { skip },
    async (t) => {
      const { db } = await setup(t, driver, url);
      const statements = new Set();
      const counted = {
        execute(sql, args) {
          statements.add(sql);
          return db.execute(sql, args);
        },
      };
      let total = 0;
      for (const count of [0, 1, 2, 3, 7, 100, 255, 256, 257, 511, 700]) {
        const run = `lot-${count}`;
        await insertManyRows(
          counted,
          dialect || db.dialect,
          "INSERT INTO cahier_parts(run_id,file_id,part_no,content_hash,storage_key,byte_count)",
          Array.from({ length: count }, (_, i) => [run, "f", i, "h", "k", i]),
        );
        total += count;
        const [stored] = await db.query(
          "SELECT COUNT(*) total FROM cahier_parts",
        );
        assert.equal(Number(stored.total), total);
      }
      // MariaDB connections keep each distinct statement.
      assert.ok(statements.size <= 9, `${statements.size} statements.`);
    },
  );
}

for (const [name, damage] of [
  ["lost", ({ data }, key) => data.delete(key)],
  ["truncated", ({ data }, key) => data.set(key, data.get(key).slice(0, 2))],
  ["damaged", ({ data }, key) => data.set(key, Buffer.from("a  a"))],
  [
    "unreadable",
    (blobs, key) => {
      const { open } = blobs;
      blobs.open = (wanted, range) => {
        if (wanted === key) throw new Error("Unreadable blob");
        return open(wanted, range);
      };
    },
  ],
])
  for (const collector of [false, true])
    test(`a new copy replaces a ${name} original${collector ? " of the collector" : ""}`, async (t) => {
      const { blobs, state, corpus, sync, keys } = await setup(
        t,
        "sqlite",
        null,
        { collector },
      );
      state.files.set("a.txt", { body: "aaaa" });
      const [first] = await keys(await sync());
      damage(blobs, first);
      state.files.set("a.txt", { body: "aaaa", revision: "2" });
      const [second] = await keys(await sync());
      assert.notEqual(second, first);
      assert.equal(
        await new Response(await corpus.storage.open(second)).text(),
        "aaaa",
      );
    });

for (const collector of [false, true])
  test(`${collector ? "the collector" : "a source"} returns to the published content without more space`, async (t) => {
    const { blobs, state, sync, settle, corpus, send, keys } = await setup(
      t,
      "sqlite",
      null,
      { fileLimit: collector ? 12 : 8, collector },
    );
    state.files.set("a.txt", { body: "aaaa" });
    const first = await sync();
    const prepare = async (body, revision) => {
      state.now = new Date(state.now.getTime() + 1000);
      state.files.set("a.txt", { body, revision });
      const id = collector ? await send() : await corpus.queue(state.now);
      await settle();
      const run = await corpus.run(id);
      assert.equal(run.error_code, null);
      assert.equal(run.stage, "ready");
      return id;
    };
    // Neither the published version nor the following one can be removed.
    await prepare("bbbb", "2");
    // The version that waits for its publication is compared too.
    const { write } = blobs;
    const written = [];
    blobs.write = (key, ...rest) => {
      written.push(key.split("/")[0]);
      return write(key, ...rest);
    };
    await prepare("bbbb", "2 again");
    if (collector) assert.deepEqual(written, ["originals"]);
    blobs.write = write;
    // Leaves no room for the collector either.
    if (collector)
      await corpus.storage.reserve("originals/other", 4, state.now);
    assert.deepEqual(await keys(await prepare("aaaa", "3")), await keys(first));
  });

test("a shortened file is not taken for an earlier version", async (t) => {
  const { state, corpus, sync, settle } = await setup(t, "sqlite", null, {
    fileLimit: 8,
  });
  state.files.set("a.txt", { body: "aa" });
  await sync();
  state.files.set("a.txt", { body: "bbbb", revision: "2" });
  await sync();
  state.files.set("a.txt", { body: "aa", bytes: 4, revision: "3" });
  const id = await corpus.queue(state.now);
  await settle();
  assert.equal((await corpus.run(id)).error_code, "FILE_SIZE_MISMATCH");
});

test("the collector stores only the parts that changed", async (t) => {
  const body = Buffer.alloc(collectorPartBytes * 2 + 4, 7);
  body[collectorPartBytes] = 8;
  const { db, blobs, state, inventory, sync, corpus, keys } = await setup(
    t,
    "sqlite",
    null,
    {
      // The parts and the assembled original need twice the space the first time.
      fileLimit: body.length * 2,
      collector: true,
    },
  );
  const written = [];
  const { write } = blobs;
  blobs.write = (key, ...rest) => {
    written.push(key.split("/")[0]);
    return write(key, ...rest);
  };
  state.files.set("a.bin", { body });
  const first = await sync();
  assert.deepEqual(written.splice(0), [
    "collector",
    "collector",
    "collector",
    "originals",
  ]);

  state.files.set("a.bin", { body, revision: "2" });
  const second = await sync();
  assert.deepEqual(await keys(second), await keys(first));
  assert.deepEqual(written.splice(0), ["originals"]);
  assert.equal(blobs.data.size, 1);
  const parts = () => db.query("SELECT run_id FROM cahier_parts");
  assert.deepEqual(await parts(), []);

  // An abandoned transfer leaves nothing behind once another one starts.
  state.files.set("a.bin", { body, revision: "abandoned" });
  const files = inventory();
  const { runId, missing } = await corpus.collectorBegin(files, state.now);
  const chunk = body.subarray(0, collectorPartBytes);
  await corpus.collectorPart(runId, missing[0].fileId, 0, digest(chunk), chunk);
  assert.equal((await parts()).length, 1);

  const changed = Buffer.from(body.subarray(0, collectorPartBytes + 4));
  changed[changed.length - 1] = 9;
  state.files.set("a.bin", { body: changed, revision: "3" });
  const third = await sync();
  assert.deepEqual(written, ["collector", "originals"]);
  const [key] = await keys(third);
  assert.equal(digest(blobs.data.get(key)), digest(changed));
  assert.deepEqual(await parts(), []);
});
