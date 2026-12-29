import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { directorySource } from "../../server/corpus-sources/directory.ts";
import { guardedStream } from "../../server/guarded-stream.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { privateFileBlobs } from "../../server/portable/node.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";
import {
  portableStreams,
  StreamLimitError,
} from "../../server/portable/streams.ts";

const origin = "https://cahier.example.test";
const adminToken = "local-fixture-streams-admin-token-001";
const readerToken = "local-fixture-streams-reader-token-01";
const images = Array.from({ length: 9 }, (_, i) => `image${i}.png`);

async function instance(t) {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-streams-"));
  const sourceDir = join(root, "source");
  const dataDir = join(root, "data");
  await mkdir(sourceDir);
  await mkdir(dataDir);
  for (const name of images)
    await writeFile(join(sourceDir, name), Buffer.alloc(512 * 1024, name));
  const databases = [];
  // Two instances with their own connection stand for two hosted functions.
  const start = async () => {
    const db = openLocalSqlite(join(dataDir, "cahier.sqlite"));
    databases.push(db);
    const runtime = await createPortableRuntime({
      db,
      source: directorySource(sourceDir, dataDir),
      blobs: privateFileBlobs(join(dataDir, "originaux")),
      publicOrigin: origin,
      adminToken,
      readerToken,
    });
    return {
      db,
      runtime,
      get: (path, cookie, init) =>
        runtime.fetch(
          new Request(origin + path, { headers: { cookie }, ...init }),
        ),
    };
  };
  const first = await start();
  t.after(async () => {
    await Promise.all(databases.map((db) => db.close()));
    await rm(root, { recursive: true, force: true });
  });
  const post = (path, body, cookie) =>
    first.runtime.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: { origin, "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }),
    );
  const login = async (token) => {
    const response = await post("/api/session", { token }, "");
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  };
  const admin = await login(adminToken);
  await post("/api/admin/corpus-sync", {}, admin);
  while (await first.runtime.tick());
  const { corpusPending } = await (
    await first.get("/api/admin/status", admin)
  ).json();
  if (corpusPending)
    await post(
      "/api/admin/publish",
      { corpusRunId: corpusPending.runId },
      admin,
    );
  await post(
    "/api/admin/import",
    { documents: [{ sourceKey: "a.md", filename: "a.md", content: "# Note" }] },
    admin,
  );
  await post("/api/admin/publish", {}, admin);
  const { key } = await (
    await post("/api/admin/readers", { kind: "key", label: "Autre" }, admin)
  ).json();
  return { first, second: await start(), login, admin, key };
}

const download = (name) => `/api/corpus/file?path=${name}&mode=download`;
const active = async ({ db }) =>
  Number((await db.query("SELECT COUNT(*) n FROM cahier_streams"))[0].n);

test("each access runs one export at a time across instances, freed when it ends or stops", async (t) => {
  const { first, second, login, admin, key } = await instance(t);
  const reader = await login(readerToken);
  const running = await first.get("/api/export", reader);
  assert.equal(running.status, 200);
  for (const { get } of [first, second])
    for (const cookie of [reader, await login(readerToken)]) {
      const refused = await get("/api/export", cookie);
      assert.equal(refused.status, 429);
      assert.equal(refused.headers.get("retry-after"), "60");
      assert.match(refused.headers.get("cache-control"), /no-store/);
      assert.match((await refused.json()).error, /export est déjà en cours/);
    }
  // Other accesses keep working meanwhile.
  for (const cookie of [admin, await login(key)]) {
    const other = await second.get("/api/export", cookie);
    assert.equal(other.status, 200);
    assert.equal((await other.json()).documents.length, 1);
  }
  await running.body.cancel();
  for (const { get } of [first, second, first]) {
    const next = await get("/api/export", reader);
    assert.equal(next.status, 200);
    assert.equal((await next.json()).documents.length, 1);
  }
  const head = await first.get("/api/export", reader, {
    method: "HEAD",
    headers: { cookie: reader },
  });
  assert.equal(head.status, 200);
  assert.equal(await active(first), 0);
});

test("a session waits for a download slot after six, without slowing the others", async (t) => {
  const { first, second, login, admin } = await instance(t);
  const reader = await login(readerToken);
  const held = [];
  for (const [index, name] of images.slice(0, 6).entries())
    held.push(await (index % 2 ? first : second).get(download(name), reader));
  assert.deepEqual(new Set(held.map(({ status }) => status)), new Set([200]));
  let served = 0;
  const leaving = new AbortController();
  const waiting = images.slice(6).map((name, index) =>
    first
      .get(download(name), reader, {
        headers: { cookie: reader },
        ...(index === 1 ? { signal: leaving.signal } : {}),
      })
      .then((response) => {
        if (response.status === 200) served++;
        return response;
      }),
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(served, 0);
  assert.equal(await active(first), 6);
  // Someone else with the same key, and administration, are not held back.
  for (const cookie of [await login(readerToken), admin]) {
    const other = await first.get(download(images[8]), cookie);
    assert.equal((await other.bytes()).length, 512 * 1024);
  }
  // Previews hold no slot, and a visitor who left must not consume one.
  assert.equal(
    (await first.get(`/api/corpus/file?path=${images[0]}&mode=info`, reader))
      .status,
    200,
  );
  leaving.abort();
  await held[0].body.cancel();
  assert.equal((await (await waiting[0]).bytes()).length, 512 * 1024);
  const abandoned = await waiting[1];
  assert.equal(abandoned.status, 429);
  assert.equal(abandoned.headers.get("retry-after"), "15");
  assert.equal((await (await waiting[2]).bytes()).length, 512 * 1024);
  for (const { body } of held.slice(1)) await body.cancel();
  assert.equal(await active(first), 0);
});

async function limited(t) {
  const db = openLocalSqlite();
  t.after(() => db.close());
  await initializePortableSchema(db);
  let now = Date.parse("2030-07-01T18:12:00Z");
  t.mock.method(Date, "now", () => now);
  const streams = portableStreams(db, () => new Date(now));
  const state = { cancelled: 0 };
  const open = (paced = false) =>
    streams.limit(
      { bucket: "export:reader", slots: 1, message: "", retryAfter: 1, paced },
      async () =>
        new ReadableStream({
          pull: (controller) => controller.enqueue(new Uint8Array(1)),
          cancel: () => {
            state.cancelled++;
          },
        }),
    );
  return { db, state, open, advance: (ms) => (now += ms) };
}

test("a reservation left by a stopped instance expires, while an active one is renewed", async (t) => {
  const { db, open, advance } = await limited(t);
  await db.execute(
    "INSERT INTO cahier_streams(id,bucket,expires_at) VALUES (?,?,?)",
    ["stopped", "export:reader", "2030-07-01T18:14:00.000Z"],
  );
  await assert.rejects(open(), StreamLimitError);
  advance(2 * 60_000);
  const reader = (await open()).getReader();
  for (let minute = 0; minute < 10; minute++) {
    for (let step = 0; step < 6; step++) {
      advance(10_000);
      assert.equal((await reader.read()).done, false);
    }
    await assert.rejects(open(), StreamLimitError);
  }
  // Another request took the slot: the stream must not continue without it.
  await db.execute("DELETE FROM cahier_streams");
  advance(31_000);
  await assert.rejects(async () => {
    while (!(await reader.read()).done);
  }, /STREAM_RESERVATION_LOST/);
});

test("a short database outage does not cut a download, a lost lease does", async (t) => {
  const { db, advance } = await limited(t);
  let offline = false;
  const flaky = Object.assign(Object.create(db), {
    execute: (sql, args) =>
      offline
        ? Promise.reject(new Error("base indisponible"))
        : db.execute(sql, args),
  });
  const body = await portableStreams(flaky, () => new Date(Date.now())).limit(
    { bucket: "file:x", slots: 1, message: "", retryAfter: 1 },
    async () =>
      new ReadableStream({
        pull: (controller) => controller.enqueue(new Uint8Array(1)),
      }),
  );
  const reader = body.getReader();
  const read = async () => assert.equal((await reader.read()).done, false);
  offline = true;
  advance(31_000);
  for (let step = 0; step < 3; step++) await read();
  offline = false;
  for (let step = 0; step < 3; step++) await read();
  const [{ expires_at }] = await db.query(
    "SELECT expires_at FROM cahier_streams",
  );
  assert.equal(expires_at, new Date(Date.now() + 2 * 60_000).toISOString());
  offline = true;
  advance(2 * 60_000);
  await assert.rejects(async () => {
    for (let step = 0; step < 3; step++) await reader.read();
  }, /base indisponible/);
});

test("large parts are split, so a slow client shows its progress", async () => {
  const bytes = randomBytes(300_000);
  const parts = [new Uint8Array(), bytes.subarray(0, 256 * 1024)];
  parts.push(new Uint8Array(), bytes.subarray(256 * 1024));
  const received = [];
  for await (const part of guardedStream(ReadableStream.from(parts), {
    finish() {},
  })) {
    assert.ok(part.byteLength <= 32 * 1024);
    received.push(part);
  }
  assert.deepEqual(Buffer.concat(received), bytes);
});

test("a stalled or very slow client gives its slot back", async (t) => {
  const { db, state, open, advance } = await limited(t);
  const slow = (await open(true)).getReader();
  await assert.rejects(async () => {
    for (let step = 0; step < 20; step++) {
      advance(10_000);
      await slow.read();
    }
  }, /STREAM_TOO_SLOW/);
  assert.equal(state.cancelled, 1);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = await open();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(open(), StreamLimitError);
  t.mock.timers.tick(15_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.cancelled, 2);
  await assert.rejects(stalled.getReader().read(), /STREAM_STALLED/);
  assert.equal((await db.query("SELECT id FROM cahier_streams")).length, 0);
  await (await open()).cancel();
});

test("a body that is missing or cannot be opened frees its slot", async (t) => {
  const { db } = await limited(t);
  const streams = portableStreams(db);
  const options = { bucket: "file:x", slots: 1, message: "", retryAfter: 1 };
  assert.equal(await streams.limit(options, async () => null), null);
  await assert.rejects(
    streams.limit(options, async () => {
      throw new Error("indisponible");
    }),
    /indisponible/,
  );
  assert.equal((await db.query("SELECT id FROM cahier_streams")).length, 0);
});

test("a failing source or an unavailable database does not break the response", async (t) => {
  const { db } = await limited(t);
  let released = 0;
  const failing = guardedStream(
    new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(1)),
      cancel: () => Promise.reject(new Error("source indisponible")),
    }),
    {
      check: () => Promise.reject(new Error("vérification refusée")),
      finish: () => {
        released++;
      },
    },
  );
  await assert.rejects(failing.getReader().read(), /vérification refusée/);
  assert.equal(released, 1);
  // The reservation stays until its lease ends, but the download completes.
  const offline = Object.assign(Object.create(db), {
    execute: () => Promise.reject(new Error("base indisponible")),
  });
  const body = await portableStreams(offline).limit(
    { bucket: "file:x", slots: 1, message: "", retryAfter: 1 },
    async () => new Blob(["original"]).stream(),
  );
  assert.equal(await new Response(body).text(), "original");
  assert.equal((await db.query("SELECT id FROM cahier_streams")).length, 1);
});
