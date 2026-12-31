import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { CorpusSourceError } from "../../server/corpus-sources/source.ts";
import { portableCorpus } from "../../server/portable/corpus.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";
import {
  engines,
  memoryBlobs,
  openEngine,
} from "../helpers/portable-engines.mjs";

const day = 24 * 60 * 60 * 1000;

async function setup(t, driver, url, { paged = false, fileLimit } = {}) {
  const engine = openEngine(driver, url);
  t.after(() => engine.close());
  await initializePortableSchema(engine);
  // Lets a test act between two statements of a transaction.
  const db = {
    ...engine,
    transaction: (run) =>
      engine.transaction((tx) =>
        run({
          query: tx.query,
          async execute(sql, args) {
            await state.before(sql, args);
            return tx.execute(sql, args);
          },
        }),
      ),
  };
  const blobs = memoryBlobs();
  const state = {
    now: new Date("2030-07-01T08:00:00Z"),
    files: new Map(),
    downloads: [],
    fails: () => false,
    inventoryFails: () => false,
    before: async () => {},
  };
  const entries = () =>
    [...state.files].map(([id, { body, revision = "1" }]) => ({
      id,
      path: `${id}.txt`,
      mime: "text/plain",
      modifiedAt: null,
      revision,
      bytes: body.length,
    }));
  const source = {
    kind: "google-drive",
    identity: "portable-resume",
    async inventory() {
      if (state.inventoryFails())
        throw new CorpusSourceError("CORPUS_SOURCE_UNAVAILABLE");
      return entries();
    },
    ...(paged
      ? {
          pagedInventory: {
            async root() {
              return { id: "root", path: "" };
            },
            async page() {
              return { entries: entries(), folders: [] };
            },
          },
        }
      : {}),
    async open({ id }) {
      state.downloads.push(id);
      if (state.fails(id))
        throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
      return new Response(state.files.get(id).body).body;
    },
  };
  const instance = (connection) =>
    portableCorpus(connection, blobs, source, {
      fileLimit,
      clock: () => state.now,
    });
  const corpus = instance(db);
  await corpus.initialize();
  async function sync() {
    const id = await corpus.queue(state.now);
    for (let step = 0; step < 400; step++) {
      if (await corpus.tick(state.now)) continue;
      const run = await corpus.run(id);
      if (["ready", "published", "failed"].includes(run.stage)) return run;
      state.now = new Date(run.claim_until);
    }
    assert.fail("The run did not end.");
  }
  const settle = async () => {
    while (await corpus.tick(state.now));
  };
  return { blobs, state, corpus, other: instance(engine), sync, settle };
}

const letters = (count) =>
  Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i));

for (const [driver, url] of engines) {
  const skip = driver !== "sqlite" && !url;
  test(
    `portable ${driver} counts only consecutive provider failures`,
    { skip },
    async (t) => {
      const { state, sync } = await setup(t, driver, url);
      for (const id of letters(12)) state.files.set(id, { body: id });
      state.fails = () => state.downloads.length % 3 === 0;
      const run = await sync();
      assert.equal(run.error_code, "CORPUS_SOURCE_RATE_LIMITED");
      assert.equal(run.stage, "ready");
      // Five downloads failed, more than one file may fail in a row.
      assert.equal(state.downloads.length, 17);
    },
  );

  test(
    `portable ${driver} forgets the failures of an inventory that succeeded`,
    { skip },
    async (t) => {
      const { state, sync } = await setup(t, driver, url);
      state.files.set("a", { body: "a" });
      let inventories = 0;
      state.inventoryFails = () => ++inventories <= 3;
      state.fails = () => state.downloads.length <= 3;
      assert.equal((await sync()).stage, "ready");
      assert.equal(state.downloads.length, 4);
    },
  );

  // These engines let another instance write during a transaction.
  if (["postgres", "mariadb"].includes(driver))
    test(
      `portable ${driver} shares the files of a failed run with other instances`,
      { skip, timeout: 60_000 },
      async (t) => {
        const { state, corpus, other, sync, settle } = await setup(
          t,
          driver,
          url,
        );
        for (const id of letters(6)) state.files.set(id, { body: id });
        const received = new Set();
        async function interrupt() {
          state.fails = (id) => {
            if (received.size < 2) received.add(id);
            return !received.has(id);
          };
          const failed = await sync();
          assert.equal(failed.stage, "failed");
          await settle();
          state.fails = () => false;
          return failed;
        }
        const failed = await interrupt();
        const [kept] = (await corpus.rows(failed.id)).filter(
          ({ content_hash }) => content_hash,
        );

        // Readers do not wait for the inventory of the next run.
        let read;
        state.before = async (sql) => {
          if (read !== undefined || !sql.startsWith("INSERT INTO cahier_entri"))
            return;
          let timer;
          read = await Promise.race([
            other.storage
              .open(kept.storage_key)
              .then((body) => new Response(body).text()),
            new Promise((resolve) => {
              timer = setTimeout(resolve, 3000, "blocked");
            }),
          ]);
          clearTimeout(timer);
        };
        const next = await corpus.queue(state.now);
        assert.equal(await corpus.tick(state.now), true);
        assert.equal(read, kept.path[0]);

        // The copies expire just before this run would take them over.
        const due = new Date(state.now.getTime() + 7 * day);
        let expired = false;
        state.before = async (sql, args) => {
          if (expired || args?.[0] !== "storageReady") return;
          expired = true;
          await other.storage.cleanup(due);
        };
        state.downloads = [];
        while (await corpus.tick(state.now));
        assert.equal(expired, true);
        assert.equal((await corpus.run(next)).stage, "ready");
        assert.equal(state.downloads.length, 6);
        for (const row of await corpus.rows(next))
          assert.equal(
            await new Response(
              await corpus.storage.open(row.storage_key),
            ).text(),
            row.path[0],
          );
      },
    );

  test(
    `portable ${driver} counts only consecutive database failures between batches`,
    { skip },
    async (t) => {
      const { state, corpus, sync, settle } = await setup(t, driver, url, {
        paged: true,
      });
      for (let i = 0; i < 300; i++) state.files.set(`f${i}`, { body: "f" });
      let calls = 0;
      const everyOther = (statement) => async (sql) => {
        if (sql.startsWith(statement) && calls++ % 2 === 0)
          throw new Error("Temporary database failure");
      };
      state.before = everyOther(
        "DELETE FROM cahier_inventory_scan WHERE run_id=? AND item_key",
      );
      const received = new Set();
      state.fails = (id) => {
        if (received.size < 290) received.add(id);
        return !received.has(id);
      };
      const failed = await sync();
      assert.equal(calls, 10);
      assert.equal(failed.error_code, "CORPUS_SOURCE_RATE_LIMITED");
      await settle();

      calls = 0;
      state.before = everyOther("DELETE FROM cahier_entries");
      state.downloads = [];
      state.fails = () => false;
      const last = await sync();
      assert.equal(last.stage, "ready");
      assert.equal(calls, 10);
      assert.equal(state.downloads.length, 10);
      assert.equal((await corpus.rows(last.id)).length, 300);
    },
  );

  test(
    `portable ${driver} takes over a long failed run in batches`,
    { skip },
    async (t) => {
      const { state, corpus, sync, settle } = await setup(t, driver, url);
      const ids = Array.from({ length: 70 }, (_, i) => `f${i}`);
      for (const id of ids) state.files.set(id, { body: id });
      const received = new Set();
      state.fails = (id) => {
        if (received.size < 66) received.add(id);
        return !received.has(id);
      };
      assert.equal((await sync()).stage, "failed");
      await settle();

      // A run that fails between two batches leaves the reserve untouched.
      const next = await corpus.queue(state.now);
      assert.equal(await corpus.tick(state.now), true);
      assert.equal(await corpus.tick(state.now), true);
      const reused = async () =>
        (await corpus.rows(next)).filter(({ content_hash }) => content_hash)
          .length;
      assert.equal(await reused(), 64);
      // Only the takeover fails, not the record of the failure itself.
      state.before = async (sql, args) => {
        if (args?.[1] === "failedRun" && args[0].includes('"reuse"'))
          throw new Error("Temporary database failure");
      };
      for (let attempt = 0; attempt < 4; attempt++) {
        await corpus.tick(state.now);
        state.now = new Date((await corpus.run(next)).claim_until || state.now);
      }
      assert.equal((await corpus.run(next)).stage, "failed");
      state.before = async () => {};
      await settle();
      state.downloads = [];
      state.fails = () => false;
      assert.equal((await sync()).stage, "ready");
      assert.equal(state.downloads.length, 4);
    },
  );

  for (const paged of [false, true])
    test(
      `portable ${driver} resumes the verified files of a failed ${paged ? "paged " : ""}run`,
      { skip },
      async (t) => {
        const { state, blobs, corpus, sync, settle } = await setup(
          t,
          driver,
          url,
          { paged },
        );
        for (const id of letters(6)) state.files.set(id, { body: `${id}1` });
        const first = await sync();
        await corpus.publish(state.now, first.id);
        for (const id of letters(5))
          state.files.set(id, { body: `${id}22`, revision: "2" });

        const order = (await corpus.rows(first.id)).map(({ path }) => path[0]);
        const changed = order.filter((id) => id !== "f");
        const blocked = changed[3];
        state.downloads = [];
        state.fails = (id) => id === blocked;
        const failed = await sync();
        assert.equal(failed.stage, "failed");
        assert.equal(failed.error_code, "CORPUS_SOURCE_RATE_LIMITED");
        assert.deepEqual(state.downloads, [
          ...changed.slice(0, 3),
          ...Array(4).fill(blocked),
        ]);
        await settle();
        const kept = blobs.data.size;

        // A file that changed meanwhile is received again.
        state.files.set(changed[0], { body: "nouveau", revision: "3" });
        state.downloads = [];
        const again = await sync();
        assert.equal(again.stage, "failed");
        assert.deepEqual(state.downloads, [
          changed[0],
          ...Array(4).fill(blocked),
        ]);
        state.downloads = [];
        state.fails = () => false;
        const last = await sync();
        assert.equal(last.stage, "ready");
        assert.deepEqual(state.downloads, changed.slice(3));
        await corpus.publish(state.now, last.id);
        await settle();
        assert.equal(kept, 9);
        // Six published originals, five new ones, none left from failed runs.
        assert.equal(blobs.data.size, 11);
        for (const row of await corpus.rows(last.id)) {
          const id = row.path[0];
          const { body } = state.files.get(id);
          assert.equal(Number(row.version_no), id === "f" ? 1 : 2);
          assert.equal(
            row.content_hash,
            createHash("sha256").update(body).digest("hex"),
          );
          assert.equal(
            await new Response(
              await corpus.storage.open(row.storage_key),
            ).text(),
            body,
          );
        }
      },
    );

  test(
    `portable ${driver} frees the files of a failed run under pressure, then after a week`,
    { skip },
    async (t) => {
      const { state, blobs, corpus, sync, settle } = await setup(
        t,
        driver,
        url,
        { fileLimit: 16 },
      );
      for (const [revision, body] of [
        ["1", "aaaa"],
        ["2", "AAAA"],
      ]) {
        state.files.set("a", { body, revision });
        await corpus.publish(state.now, (await sync()).id);
      }
      // Only the first file requested is received.
      async function interrupt() {
        state.downloads = [];
        state.fails = (id) => id !== state.downloads[0];
        const run = await sync();
        assert.equal(run.stage, "failed");
        await settle();
        state.fails = () => false;
      }
      const history = [...blobs.data.keys()];
      state.files.set("b", { body: "bbbb" });
      state.files.set("c", { body: "cccc" });
      await interrupt();
      assert.equal(blobs.data.size, 3);
      assert.equal((await corpus.storage.status()).recoverableBytes, 4);

      // The unused copy gives way before the published history does.
      state.files.delete("b");
      state.files.delete("c");
      state.files.set("d", { body: "ddddd" });
      assert.equal((await sync()).stage, "ready");
      await settle();
      assert.equal(blobs.data.size, 3);
      for (const key of history) assert.ok(blobs.data.has(key));

      state.files.set("e", { body: "e" });
      state.files.set("g", { body: "g" });
      await interrupt();
      assert.equal(blobs.data.size, 4);
      const due = new Date(await corpus.pendingAt(state.now));
      assert.ok(due > state.now && due - state.now <= 7 * day);
      state.now = due;
      await settle();
      assert.equal(blobs.data.size, 3);
      assert.equal(await corpus.pendingAt(state.now), null);
    },
  );
}

test("a failed collector run keeps the files it had already assembled", async (t) => {
  const db = openEngine("sqlite");
  t.after(() => db.close());
  await initializePortableSchema(db);
  const blobs = memoryBlobs();
  let now = new Date("2030-07-01T08:00:00Z");
  const corpus = portableCorpus(
    db,
    blobs,
    { kind: "directory", identity: "portable-resume-collector" },
    { clock: () => now },
  );
  await corpus.initialize();
  const files = letters(3).map((id) => ({
    id,
    path: `${id}.txt`,
    mime: null,
    modifiedAt: null,
    revision: "1",
    bytes: 1,
  }));
  async function send() {
    const { runId, missing } = await corpus.collectorBegin(files, now);
    for (const { id, fileId } of missing)
      await corpus.collectorPart(
        runId,
        fileId,
        0,
        createHash("sha256").update(id).digest("hex"),
        Buffer.from(id),
      );
    await corpus.collectorFinish(runId, files);
    return { runId, missing };
  }
  const { runId } = await send();
  assert.equal(await corpus.tick(now), true);
  const { write } = blobs;
  blobs.write = async (key, body) => {
    await body.cancel();
    throw new Error("Temporary blob provider failure");
  };
  while ((await corpus.run(runId)).stage !== "failed") {
    await corpus.tick(now);
    now = new Date((await corpus.run(runId)).claim_until || now);
  }
  blobs.write = write;
  while (await corpus.tick(now));
  const next = await send();
  assert.equal(next.missing.length, 2);
  while (await corpus.tick(now));
  assert.equal((await corpus.run(next.runId)).stage, "ready");
});
