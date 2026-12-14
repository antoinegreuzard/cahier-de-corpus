import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { homeDocuments } from "../../server/home-documents.ts";
import { documentCatalog } from "../../server/document-catalog.ts";
import { readingFixture } from "../helpers/reading-fixture.mjs";

test("home selections are ordered, stable across versions and renames, and only editable by administrators", async (t) => {
  const store = openStore(),
    access = readingFixture(store);
  t.after(() => store.close());
  const files = [
    ["a.md", "# A"],
    ["b.md", "# B"],
    ["c.md", "# C"],
    ["d.md", "# D"],
  ];
  await access.publish(files);
  const catalog = documentCatalog(store, access.corpus),
    home = homeDocuments(store, catalog);
  const ids = catalog.all().documents.map((d) => d.id);
  assert.deepEqual(
    home.read().documents.map((d) => d.id),
    ids.slice(0, 3),
  );
  home.select([ids[3], ids[0]]);
  assert.deepEqual(
    home.read().documents.map((d) => d.id),
    [ids[3], ids[0]],
  );
  const next = await access.publish([
    files[0],
    files[1],
    files[2],
    ["renamed.md", "# D updated"],
  ]);
  assert.match(home.read().documents[0].href, new RegExp(next));
  assert.equal(home.read().selection[0].path, "renamed.md");
  await access.publish(files.slice(0, 3));
  assert.equal(home.read().selection[0].available, false);
  assert.deepEqual(
    home.read().documents.map((d) => d.id),
    [ids[0]],
  );
  home.select([ids[3], ids[0]]); // A missing existing pin can be retained without inventing one.
  for (const invalid of [
    null,
    "a",
    [null],
    [ids[0], ids[0]],
    ids,
    ["x".repeat(201)],
    ["not-published"],
  ])
    assert.throws(() => home.select(invalid));
  const server = createApp({
    store,
    corpusAccess: access,
    token: "a".repeat(40),
    viewerToken: "r".repeat(40),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = {
    authorization: `Bearer ${"a".repeat(40)}`,
    "content-type": "application/json",
  };
  const login = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "r".repeat(40) }),
  });
  const reader = {
    cookie: login.headers.get("set-cookie").split(";")[0],
    "content-type": "application/json",
  };
  assert.equal((await fetch(base + "/api/home-documents")).status, 401);
  assert.equal(
    (await fetch(base + "/api/admin/home-documents", { headers: reader }))
      .status,
    401,
  );
  assert.equal(
    (
      await fetch(base + "/api/admin/home-documents", {
        method: "POST",
        headers: reader,
        body: '{"ids":[]}',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(base + "/api/admin/home-documents", {
        method: "POST",
        headers: { ...admin, origin: "https://foreign.invalid" },
        body: '{"ids":[]}',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/admin/home-documents", {
        method: "POST",
        headers: admin,
        body: '{"ids":["unknown"]}',
      })
    ).status,
    400,
  );
  const saved = await fetch(base + "/api/admin/home-documents", {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ ids: [ids[2], ids[1]] }),
  });
  assert.equal(saved.status, 200);
  const response = await fetch(base + "/api/home-documents", {
    headers: reader,
  });
  assert.match(response.headers.get("cache-control"), /no-store/);
  const published = await response.json();
  assert.deepEqual(
    published.documents.map((d) => d.id),
    [ids[2], ids[1]],
  );
  assert.equal(published.selection, undefined);
  assert.deepEqual(
    homeDocuments(store, catalog)
      .read()
      .selection.map((d) => d.id),
    [ids[2], ids[1]],
  );
  home.select([]);
  assert.equal(home.read().documents.length, 3);
});
