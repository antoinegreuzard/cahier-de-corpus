import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { portableCorpus } from "../../server/portable/corpus.ts";
import { portableReading } from "../../server/portable/reading.ts";
import { portableRetention } from "../../server/portable/retention.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";

const start = new Date("2030-07-01T10:00:00Z");
const input = (revision, bytes = 4) => ({
  id: "file",
  path: "test.txt",
  mime: "text/plain",
  modifiedAt: null,
  revision: `v${revision}`,
  bytes,
});

const database = (driver, url) => {
  if (driver === "sqlite") return openLocalSqlite();
  const db = openPortableDatabase({
    driver,
    url,
    authToken: "local-test-token",
  });
  const suffix = randomBytes(5).toString("hex");
  const tables = new Set();
  function scope(sql) {
    return sql.replace(/\bcahier_\w+\b/g, (entry) => {
      const name = `${entry}_${suffix}`;
      if (sql.startsWith(`CREATE TABLE IF NOT EXISTS ${entry} `))
        tables.add(name);
      return name;
    });
  }
  const query = (tx) => ({
    execute: (sql, args) => tx.execute(scope(sql), args),
    query: (sql, args) => tx.query(scope(sql), args),
  });
  return {
    ...query(db),
    transaction: (run) => db.transaction((tx) => run(query(tx))),
    dialect: db.dialect,
    async close() {
      try {
        for (const table of tables)
          await db.execute(`DROP TABLE IF EXISTS ${table}`);
      } finally {
        await db.close();
      }
    },
  };
};

function fixture() {
  const data = new Map();
  return {
    data,
    allowedToDelete: true,
    async write(key, body) {
      data.set(key, new Uint8Array(await new Response(body).arrayBuffer()));
    },
    async open(key, range) {
      const bytes = data.get(key);
      if (!bytes) return null;
      const selected = range
        ? bytes.slice(range.offset, range.offset + range.length)
        : bytes;
      return new Response(selected).body;
    },
    async remove(key) {
      if (!this.allowedToDelete)
        throw new Error("Temporary blob provider failure");
      data.delete(key);
    },
  };
}

for (const [engine, url] of [
  ["sqlite", null],
  ["postgres", process.env.CAHIER_TEST_RUNTIME_POSTGRES_URL],
  ["mariadb", process.env.CAHIER_TEST_RUNTIME_MARIADB_URL],
  ["libsql", process.env.CAHIER_TEST_RUNTIME_LIBSQL_URL],
]) {
  test(
    `portable retention enforces the ${engine} budget and preserves a pinned historical stream`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const db = database(engine, url);
      t.after(() => db.close());
      const blobs = fixture();
      let ms = start.getTime();
      const clock = () => new Date(ms);
      let version = 1;
      const setup = [
        db,
        blobs,
        {
          kind: "google-drive",
          identity: "portable-retention",
          async inventory() {
            return [input(version)];
          },
          async open() {
            return new Response(String(version).repeat(4)).body;
          },
        },
        { fileLimit: 12, clock },
      ];
      const corpus = portableCorpus(...setup);
      const reading = portableReading(db, corpus);
      await initializePortableSchema(db);
      await corpus.initialize();
      async function publish(revision) {
        version = revision;
        ms += 1000;
        const id = await corpus.queue(clock());
        assert.equal(await corpus.tick(clock()), true);
        assert.equal(await corpus.tick(clock()), true);
        assert.equal(await corpus.tick(clock()), false);
        await corpus.publish(clock(), id);
        return id;
      }
      const first = await publish(1);
      const second = await publish(2);
      const third = await publish(3);
      assert.equal((await corpus.storage.status()).recoverableBytes, 8);
      const pinned = await reading.file(
        new Request("https://example.test/"),
        new URLSearchParams({
          path: "test.txt",
          mode: "download",
          snapshot: first,
        }),
      );
      assert.equal((await corpus.storage.status()).protectedBytes, 8);
      const fourth = await publish(4);
      assert.equal(await pinned.text(), "1111");
      assert.equal((await corpus.rows(second))[0].version_no, 2);
      const secondKey = (await corpus.rows(second))[0].storage_key;
      assert.equal(await corpus.storage.open(secondKey), null);
      const history = await reading.file(
        new Request("https://example.test/"),
        new URLSearchParams({ path: "test.txt", snapshot: fourth }),
      );
      assert.deepEqual(
        history.history.map(({ version }) => version),
        [4, 3, 1],
      );
      const snapshot = await corpus.run(third);
      assert.equal(snapshot.stage, "published");
      const accounting = await corpus.storage.status();
      assert.equal(accounting.fileBytes, 12);
      assert.equal(accounting.reservedBytes, 0);
      assert.equal(accounting.totalPruned.bytes, 4);
      const restarted = portableCorpus(...setup);
      await restarted.initialize();
      assert.equal((await restarted.storage.status()).fileBytes, 12);
      assert.equal(blobs.data.size, 3);
      const locks = await Promise.all(
        [first, third].map(async (snapshot) =>
          restarted.storage.open(
            (await restarted.rows(snapshot))[0].storage_key,
          ),
        ),
      );
      try {
        await assert.rejects(
          () => restarted.storage.reserve("originals/new", 4, clock()),
          /CORPUS_RETENTION_RETRY_REQUIRED/,
        );
      } finally {
        await Promise.all(locks.map((stream) => stream.cancel()));
      }
    },
  );

  test(
    `portable retention reclaims older identical ${engine} copies in a batch`,
    { skip: engine !== "sqlite" && !url },
    async (t) => {
      const db = database(engine, url);
      t.after(() => db.close());
      const blobs = fixture();
      const storage = portableRetention(db, blobs, {
        fileLimit: 12,
        clock: () => start,
      });
      await initializePortableSchema(db);
      const digest = createHash("sha256").update("same").digest("hex");
      // Earlier installations may have written a new blob for each metadata
      // change, then reused the latest blob in subsequent snapshots.
      for (const [run, key] of [
        ["01", "originals/a"],
        ["02", "originals/b"],
        ["03", "originals/c"],
        ["04", "originals/c"],
      ]) {
        await db.execute(
          "INSERT INTO cahier_runs(id,stage,created_at) VALUES (?,'published',?)",
          [run, start.toISOString()],
        );
        await db.execute(
          "INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash,storage_key,byte_count) VALUES (?,'file','path','file','{}','fingerprint',1,?,?,4)",
          [run, digest, key],
        );
        if (!blobs.data.has(key))
          await blobs.write(key, new Response("same").body);
      }
      // The file is absent from the current snapshot, so the latest available
      // version must be protected by the retention rule itself.
      await db.execute(
        "INSERT INTO cahier_runs(id,stage,created_at) VALUES ('current','published',?)",
        [start.toISOString()],
      );
      await db.execute(
        "UPDATE cahier_config SET value='current' WHERE name IN ('active','head','published')",
      );
      await storage.initialize();
      assert.equal((await storage.status()).recoverableBytes, 8);
      const pinned = await storage.open("originals/a");
      assert.equal((await storage.status()).recoverableBytes, 4);
      assert.equal(await new Response(pinned).text(), "same");
      assert.equal(await storage.reserve("originals/new", 8, start), 8);
      assert.deepEqual([...blobs.data.keys()], ["originals/c"]);
      assert.equal(
        await new Response(await storage.open("originals/c")).text(),
        "same",
      );
      const history = await db.query(
        "SELECT run_id,version_no,content_hash FROM cahier_entries ORDER BY run_id",
      );
      assert.deepEqual(
        history.map(({ run_id, version_no, content_hash }) => [
          run_id,
          Number(version_no),
          content_hash,
        ]),
        ["01", "02", "03", "04"].map((run) => [run, 1, digest]),
      );
    },
  );
}

test("archive reads use the retained original when an identical copy was pruned", async (t) => {
  const db = openLocalSqlite();
  t.after(() => db.close());
  const blobs = fixture();
  const retained = "inventaire-a.zip";
  const replaced = "inventaire-z.zip";
  const member = "preuve.txt";
  const archive = (value) =>
    zipEntries([[member, Buffer.from(value).toString("base64")]]);
  const original = archive("Pièce fictive");
  const newer = archive("Nouvelle pièce");
  let now = start;
  const entries = new Map(
    [retained, replaced].map((path) => [
      path,
      { revision: "1", body: original },
    ]),
  );
  const corpus = portableCorpus(
    db,
    blobs,
    {
      kind: "google-drive",
      identity: "portable-retention-archives",
      async inventory() {
        return [...entries].map(([path, { revision, body }]) => ({
          id: path,
          path,
          revision,
          bytes: body.length,
          mime: "application/zip",
          modifiedAt: null,
        }));
      },
      async open({ id }) {
        return new Response(entries.get(id).body).body;
      },
    },
    { fileLimit: original.length * 2 + newer.length, clock: () => now },
  );
  await initializePortableSchema(db);
  await corpus.initialize();

  async function publish(files) {
    const snapshot = await corpus.queue(now);
    for (let step = 0; step <= files; step++)
      assert.equal(await corpus.tick(now), true);
    assert.equal(await corpus.tick(now), false);
    await corpus.publish(now, snapshot);
    return snapshot;
  }

  const snapshot = await publish(2);
  const [first, second] = await corpus.rows(snapshot);
  assert.equal(first.content_hash, second.content_hash);
  assert.notEqual(first.storage_key, second.storage_key);
  assert.equal(second.path, replaced);
  now = new Date(start.getTime() + 1000);
  entries.set(replaced, { revision: "2", body: newer });
  await publish(1);
  await corpus.storage.reserve("originals/pressure", 1, now);
  assert.ok(blobs.data.has(first.storage_key));
  assert.equal(blobs.data.has(second.storage_key), false);

  const reading = portableReading(db, corpus);
  const file = (path, query) =>
    reading.file(
      new Request("https://example.test/"),
      new URLSearchParams({ path, snapshot, ...query }),
    );
  const listing = await file(retained, { mode: "members" });
  assert.deepEqual(
    listing.members.map(({ path }) => path),
    [member],
  );
  assert.deepEqual(await file(retained, { mode: "text", member }), {
    body: "Pièce fictive",
  });
  await assert.rejects(() => file(replaced, { mode: "members" }), {
    message: "ARCHIVE_UNAVAILABLE",
  });
  assert.deepEqual(
    await reading.locate(new URLSearchParams({ path: member, snapshot })),
    {
      matches: [{ archivePath: retained, member }],
      unreadable: 1,
      nextOffset: null,
    },
  );
});

test("historical HTML uses an available copy of a retained resource", async (t) => {
  const db = openLocalSqlite();
  t.after(() => db.close());
  const blobs = fixture();
  const image = Buffer.from([137, 80, 78, 71]);
  const replacement = Buffer.from([137, 80, 78, 72]);
  const atlas = Buffer.from('<main><img src="figure-a.png"></main>');
  const entries = new Map([
    ["atlas.html", { body: atlas, revision: "1", mime: "text/html" }],
    ["figure-a.png", { body: image, revision: "1", mime: "image/png" }],
    ["figure-z.png", { body: image, revision: "1", mime: "image/png" }],
  ]);
  let now = start;
  const corpus = portableCorpus(
    db,
    blobs,
    {
      kind: "google-drive",
      identity: "portable-retention-html-resources",
      async inventory() {
        return [...entries].map(([path, { body, revision, mime }]) => ({
          id: path,
          path,
          revision,
          mime,
          bytes: body.length,
          modifiedAt: null,
        }));
      },
      async open({ id }) {
        return new Response(entries.get(id).body).body;
      },
    },
    { fileLimit: atlas.length + image.length * 3, clock: () => now },
  );
  await initializePortableSchema(db);
  await corpus.initialize();
  async function publish(files) {
    const snapshot = await corpus.queue(now);
    for (let step = 0; step <= files; step++)
      assert.equal(await corpus.tick(now), true);
    assert.equal(await corpus.tick(now), false);
    await corpus.publish(now, snapshot);
    return snapshot;
  }
  const snapshot = await publish(3);
  const [retained, pruned] = (await corpus.rows(snapshot)).filter(({ path }) =>
    path.endsWith(".png"),
  );
  assert.equal(retained.content_hash, pruned.content_hash);
  now = new Date(start.getTime() + 1000);
  entries.set(pruned.path, {
    body: replacement,
    revision: "2",
    mime: "image/png",
  });
  await publish(1);
  await corpus.storage.reserve("originals/pressure", 1, now);
  assert.equal(blobs.data.has(pruned.storage_key), false);
  assert.equal(blobs.data.has(retained.storage_key), true);
  const preview = await portableReading(db, corpus).file(
    new Request("https://example.test/", {
      headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" },
    }),
    new URLSearchParams({ path: "atlas.html", mode: "html", snapshot }),
  );
  assert.ok(
    (await preview.text()).includes(
      `data:image/png;base64,${image.toString("base64")}`,
    ),
  );
});

test("abandoned collector fragments and reservations are reclaimable across restarts without freeing unconfirmed deletions", async (t) => {
  const db = openLocalSqlite();
  t.after(() => db.close());
  let ms = start.getTime();
  const clock = () => new Date(ms);
  const blobs = fixture();
  const source = { kind: "directory", identity: "collector-retention" };
  const options = { fileLimit: 8, clock };
  const corpus = portableCorpus(db, blobs, source, options);
  await initializePortableSchema(db);
  await corpus.initialize();
  const received = await corpus.collectorBegin([input(1)], clock());
  const file = received.missing[0].fileId;
  const data = Buffer.from("part");
  const hash = createHash("sha256").update(data).digest("hex");
  assert.deepEqual(
    await corpus.collectorPart(received.runId, file, 0, hash, data),
    { nextPart: 1 },
  );
  assert.deepEqual(
    await corpus.collectorPart(received.runId, file, 0, hash, data),
    { nextPart: 1 },
  );
  await corpus.storage.reserve("originals/lost", 4, clock());
  await blobs.write("originals/lost", new Response("lost").body);
  assert.equal((await corpus.storage.status()).reservedBytes, 4);
  ms += 25 * 60 * 60 * 1000;
  const restarted = portableCorpus(db, blobs, source, options);
  await restarted.initialize();
  blobs.allowedToDelete = false;
  assert.equal(await restarted.tick(clock()), true);
  assert.equal(
    (await restarted.run(received.runId)).error_code,
    "CORPUS_COLLECTOR_EXPIRED",
  );
  assert.equal((await restarted.storage.status()).fileBytes, 8);
  assert.equal(
    await restarted.storage.pendingAt(),
    new Date(ms + 60000).toISOString(),
  );
  blobs.allowedToDelete = true;
  ms += 60000;
  assert.equal(await restarted.tick(clock()), true);
  assert.equal(await restarted.storage.pendingAt(), null);
  assert.equal((await restarted.storage.status()).fileBytes, 0);
  assert.equal(blobs.data.size, 0);
});

test("retention rejects overcommit, retries after an open stream closes, and upgrades an existing portable ledger", async (t) => {
  const db = openLocalSqlite();
  t.after(() => db.close());
  const blobs = fixture();
  await initializePortableSchema(db);
  for (const [key, version] of [
    ["older", 1],
    ["latest", 2],
  ]) {
    await db.execute(
      "INSERT INTO cahier_runs(id,stage,created_at) VALUES (?,'published',?)",
      [key, start.toISOString()],
    );
    await db.execute(
      "INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash,storage_key,byte_count) VALUES (?,'file','path','file','{}','fingerprint',?,?,?,4)",
      [key, version, key, key],
    );
    await blobs.write(key, new Response(key.slice(0, 4)).body);
  }
  await db.execute(
    "UPDATE cahier_config SET value='latest' WHERE name IN ('active','head','published')",
  );
  const storage = portableRetention(db, blobs, {
    fileLimit: 8,
    clock: () => start,
  });
  await storage.initialize();
  assert.equal((await storage.status()).fileBytes, 8);
  await assert.rejects(
    () => storage.reserve("too-large", 9, start),
    /CORPUS_STORAGE_BUDGET_REACHED/,
  );
  const pinned = await storage.open("older");
  await assert.rejects(
    () => storage.reserve("new", 4, start),
    /CORPUS_RETENTION_RETRY_REQUIRED/,
  );
  await pinned.cancel();
  assert.equal(await storage.reserve("new", 4, start), 4);
  assert.equal(await storage.open("older"), null);
  assert.equal((await storage.status()).fileBytes, 8);
  await storage.discard("new", start);
  await storage.cleanup(start);
  assert.equal(
    await new Response(
      await storage.open("latest", { offset: 1, length: 2 }),
    ).text(),
    "at",
  );
  assert.equal(await storage.reserve("partial", 64, start, false), 4);
  assert.equal((await storage.status()).reservedBytes, 4);
  await assert.rejects(
    () => storage.reserve("overflow", 1, start),
    /CORPUS_RETENTION_RETRY_REQUIRED/,
  );
});

test("collector expiry and pins on protected originals cannot postpone a definitive storage-budget rejection", async (t) => {
  const db = openLocalSqlite();
  t.after(() => db.close());
  const blobs = fixture();
  const clock = () => start;
  const corpus = portableCorpus(
    db,
    blobs,
    { kind: "directory", identity: "protected-collector" },
    { fileLimit: 8, clock },
  );
  await initializePortableSchema(db);
  await corpus.initialize();
  const firstFiles = [input(1)];
  const initial = await corpus.collectorBegin(firstFiles, clock());
  const first = Buffer.from("keep");
  await corpus.collectorPart(
    initial.runId,
    initial.missing[0].fileId,
    0,
    createHash("sha256").update(first).digest("hex"),
    first,
  );
  await corpus.collectorFinish(initial.runId, firstFiles);
  await corpus.tick(clock());
  await corpus.tick(clock());
  await corpus.publish(clock(), initial.runId);
  const [{ storage_key: key }] = await corpus.rows(initial.runId);
  const stream = await corpus.storage.open(key);
  const waiting = await corpus.collectorBegin([input(2, 5)], clock());
  const next = Buffer.from("extra");
  assert.ok(await corpus.storage.pendingAt());
  await assert.rejects(
    () =>
      corpus.collectorPart(
        waiting.runId,
        waiting.missing[0].fileId,
        0,
        createHash("sha256").update(next).digest("hex"),
        next,
      ),
    /CORPUS_STORAGE_BUDGET_REACHED/,
  );
  const { cleanup } = await corpus.storage.status();
  assert.equal(cleanup.state, "capacity");
  assert.equal(cleanup.retryAt, null);
  assert.equal(await new Response(stream).text(), "keep");
});

async function sourceWithBudget(t, fileLimit) {
  const db = openLocalSqlite();
  t.after(() => db.close());
  const blobs = fixture();
  let ms = start.getTime();
  const clock = () => new Date(ms);
  let entry;
  let content;
  let opened = 0;
  const source = {
    kind: "google-drive",
    identity: "budgeted-originals",
    async inventory() {
      return [entry];
    },
    async open() {
      opened++;
      return new Response(content).body;
    },
  };
  await initializePortableSchema(db);
  async function connect() {
    const corpus = portableCorpus(db, blobs, source, { fileLimit, clock });
    await corpus.initialize();
    return corpus;
  }
  const corpus = await connect();
  async function enqueue(revision, text, bytes = Buffer.byteLength(text)) {
    entry = input(revision, bytes);
    content = text;
    ms += 2000;
    const id = await corpus.queue(clock());
    assert.equal(await corpus.tick(clock()), true);
    return id;
  }
  async function publish(revision, text, bytes) {
    const id = await enqueue(revision, text, bytes);
    assert.equal(await corpus.tick(clock()), true);
    assert.equal(await corpus.tick(clock()), false);
    await corpus.publish(clock(), id);
    return id;
  }
  return {
    db,
    corpus,
    connect,
    clock,
    enqueue,
    publish,
    opened: () => opened,
    advanceTo: (date) => {
      ms = Date.parse(date);
    },
    originals: () =>
      [...blobs.data.values()].map((body) => Buffer.from(body).toString()),
  };
}

test("unknown-size originals use available capacity and reclaim only the space needed by the stream", async (t) => {
  const { db, corpus, originals, clock, publish } = await sourceWithBudget(
    t,
    12,
  );
  await publish(1, "1111");
  await publish(2, "2222");
  // An old process may have left an oversized reservation hint on upgrade.
  await db.execute(
    "UPDATE cahier_config SET value=? WHERE name='storageDemand'",
    [
      JSON.stringify({
        bytes: 12,
        until: new Date(clock().getTime() + 60_000).toISOString(),
      }),
    ],
  );
  await publish(3, "3", null);
  await corpus.tick(clock());
  assert.deepEqual(originals(), ["1111", "2222", "3"]);
  assert.equal((await corpus.storage.status()).totalPruned.contents, 0);

  await publish(4, "4444", null);
  await corpus.tick(clock());
  assert.deepEqual(originals(), ["2222", "3", "4444"]);
  assert.deepEqual((await corpus.storage.status()).totalPruned, {
    bytes: 4,
    contents: 1,
  });
});

for (const bytes of [4, null])
  test(`a ${bytes === null ? "previously measured" : "known"} original defers download while waiting for capacity`, async (t) => {
    const { corpus, connect, clock, enqueue, publish, opened, advanceTo } =
      await sourceWithBudget(t, 8);
    const first = await publish(1, "1111");
    const second = await publish(2, "2222");
    const [{ storage_key: key }] = await corpus.rows(first);
    const pinned = await corpus.storage.open(key);
    const id = await enqueue(3, "3333", bytes);
    assert.equal(await corpus.tick(clock()), false);
    // The content is compared once with the published original, which would
    // need no space. It is not read again while waiting.
    const beforeRetry = bytes === null ? 4 : 3;
    assert.equal(opened(), beforeRetry);
    const waiting = await corpus.run(id);
    assert.equal(waiting.error_code, "CORPUS_RETENTION_RETRY_REQUIRED");

    const restarted = await connect();
    advanceTo(waiting.claim_until);
    assert.equal(await restarted.tick(clock()), false);
    assert.equal(opened(), beforeRetry);
    assert.equal((await restarted.run(second)).stage, "published");

    await pinned.cancel();
    advanceTo((await restarted.run(id)).claim_until);
    assert.equal(await restarted.tick(clock()), true);
    assert.equal(opened(), beforeRetry + 1);
    assert.equal(await restarted.tick(clock()), false);
    await restarted.publish(clock(), id);
    assert.equal(await restarted.storage.open(key), null);
  });
