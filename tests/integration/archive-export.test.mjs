import test from "node:test";
import assert from "node:assert/strict";
import { ReaderAccess } from "../../server/reader-access.ts";
import { openStore } from "../../server/store.ts";
import { archiveExport, textStream } from "../../server/archive-export.ts";
import { CORPUS_CHUNK } from "../../server/corpus-storage.ts";

test("streaming archive exports preserve every published original and version across base64 chunk boundaries and legacy storage", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const originals = [
    0,
    1,
    2,
    3,
    CORPUS_CHUNK - 1,
    CORPUS_CHUNK,
    CORPUS_CHUNK + 1,
  ].map((n, i) => Buffer.alloc(n, i + 1));
  for (const [i, bytes] of originals.entries()) {
    store.import([
      {
        sourceKey: "history.bin",
        filename: "history.bin",
        dataBase64: bytes.toString("base64"),
        ...(i === 1 ? { sourceRevision: "upstream-v2" } : {}),
      },
    ]);
    store.publish();
  }
  const latest = store.db.prepare("SELECT max(id) id FROM revisions").get().id;
  store.db
    .prepare("DELETE FROM revision_chunks WHERE revision_id=?")
    .run(latest);
  store.db
    .prepare("UPDATE revisions SET blob=? WHERE id=?")
    .run(originals.at(-1), latest);
  store.import([
    {
      sourceKey: "pending.md",
      filename: "pending.md",
      content: "never export pending drafts",
    },
  ]);
  const publications = store.publications();
  const chunks = [...archiveExport(store, new Date("2026-10-27T10:00:00Z"))];
  assert.ok(chunks.every((chunk) => Buffer.byteLength(chunk) < 400000));
  const result = JSON.parse(chunks.join(""));
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.exportedAt, "2026-10-27T10:00:00.000Z");
  assert.equal(result.documents.length, originals.length);
  result.documents.forEach((row, i) => {
    assert.equal(row.sourceKey, "history.bin");
    assert.deepEqual(Buffer.from(row.dataBase64, "base64"), originals[i]);
    assert.equal(
      row.sourceRevision,
      i === 1 ? "upstream-v2" : store.getSetting("instanceId") + ":" + (i + 1),
    );
  });
  assert.deepEqual(
    result.publications,
    JSON.parse(JSON.stringify(publications)),
  );
  const recovered = openStore();
  t.after(() => recovered.close());
  recovered.import(result.documents);
  recovered.publish();
  assert.deepEqual(
    Buffer.from(recovered.download(recovered.list()[0].id, 7).blob),
    originals.at(-1),
  );
});

test("an export starts without reading originals, fixes its publication cutoff and exports empty archives", (t) => {
  const empty = openStore();
  t.after(() => empty.close());
  assert.deepEqual(
    JSON.parse([...archiveExport(empty, new Date())].join("")).documents,
    [],
  );
  empty.import([
    { sourceKey: "first.md", filename: "first.md", content: "first" },
  ]);
  empty.publish();
  const prepare = empty.db.prepare.bind(empty.db);
  let originalsRead = 0;
  empty.db.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      ...statement,
      get(...args) {
        if (sql.includes("FROM revision_chunks") || sql.includes("substr(blob"))
          originalsRead++;
        return statement.get(...args);
      },
    };
  };
  const stream = archiveExport(empty, new Date());
  const first = stream.next().value;
  assert.equal(originalsRead, 0);
  empty.import([
    {
      sourceKey: "later.md",
      filename: "later.md",
      content: "later publication excluded",
    },
  ]);
  empty.publish();
  const result = JSON.parse(first + [...stream].join(""));
  assert.equal(result.documents.length, 1);
  assert.equal(result.publications.length, 1);
  assert.equal(result.documents[0].sourceKey, "first.md");
  assert.ok(originalsRead > 0);
});

test("an export stream produces parts on demand and stops when it is cancelled", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  store.import([
    { sourceKey: "note.md", filename: "note.md", content: "# Été" },
  ]);
  store.publish();
  const now = new Date("2026-10-27T10:00:00Z");
  assert.equal(
    await new Response(textStream(archiveExport(store, now))).text(),
    [...archiveExport(store, now)].join(""),
  );
  let produced = 0;
  let stopped = false;
  const reader = textStream(
    (function* () {
      try {
        while (true) yield String(produced++);
      } finally {
        stopped = true;
      }
    })(),
  ).getReader();
  await reader.read();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(produced <= 2);
  await reader.cancel();
  assert.equal(stopped, true);
});

test("HTTP exports apply backpressure and run one export at a time per access, released on disconnect", async (t) => {
  const { createApp } = await import("../../server/app.ts");
  const { once } = await import("node:events");
  const { randomBytes } = await import("node:crypto");
  const store = openStore();
  for (let i = 0; i < 4; i++) {
    store.import([
      {
        sourceKey: "large.bin",
        filename: "large.bin",
        dataBase64: Buffer.alloc(4 * 1024 * 1024, i).toString("base64"),
      },
    ]);
    store.publish();
  }
  let chunksRead = 0;
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      ...statement,
      get(...args) {
        if (sql.includes("FROM revision_chunks")) chunksRead++;
        return statement.get(...args);
      },
    };
  };
  const token = randomBytes(32).toString("hex"),
    reader = randomBytes(32).toString("hex"),
    otherReader = new ReaderAccess(store.db).create({
      kind: "key",
      label: "Independent reader",
    }).key;
  const server = createApp({ store, token, viewerToken: reader }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + "/api/export")).status, 401);
  const login = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: reader }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0],
    headers = { cookie };
  const first = await fetch(base + "/api/export", { headers });
  assert.equal(first.status, 200);
  assert.ok(
    chunksRead < 64,
    "originals must not be fully read before a slow client consumes the response",
  );
  const blocked = await fetch(base + "/api/export", { headers });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "60");
  const secondLogin = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: reader }),
  });
  assert.equal(secondLogin.status, 200);
  const secondCookie = secondLogin.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await fetch(base + "/api/export", {
        headers: { cookie: secondCookie },
      })
    ).status,
    429,
  );
  const otherLogin = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: otherReader }),
  });
  assert.equal(otherLogin.status, 200);
  const otherCookie = otherLogin.headers.get("set-cookie").split(";")[0];
  const independent = await fetch(base + "/api/export", {
    headers: { cookie: otherCookie },
  });
  assert.equal(independent.status, 200);
  await first.body.cancel();
  await independent.body.cancel();
  let next;
  for (let i = 0; i < 40; i++) {
    next = await fetch(base + "/api/export", { headers });
    if (next.status === 200) break;
    await next.body.cancel();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(next.status, 200);
  await next.body.cancel();
});
