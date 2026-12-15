import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { pageViews, pagePaths } from "../../shared/page-data.ts";
import { readingFixture } from "../helpers/reading-fixture.mjs";
import { seedPreview } from "../../server/preview-fixtures.ts";

test("page-data checks each session once, isolates roles, returns metadata and preserves every view's API data", async (t) => {
  const store = openStore(),
    corpus = readingFixture(store);
  await seedPreview(store, corpus.corpus, corpus.blobs);
  await seedPreview(store, corpus.corpus, corpus.blobs); // Idempotent after a worker restart.
  store.import([
    {
      sourceKey: "private.md",
      filename: "private.md",
      title: "PRIVATE_TITLE",
      content: "PRIVATE_BODY",
    },
  ]);
  store.publish();
  const id = store.list()[0].id;
  let reads = 0;
  const sessionStore = {
    get(key) {
      reads++;
      return key === "expired"
        ? { role: "admin", expiry: 0 }
        : key === "admin" || key === "reader"
          ? { role: key, expiry: Date.now() + 60000 }
          : undefined;
    },
    set() {},
    delete() {},
    prune() {},
  };
  const app = createApp({
    store,
    token: "a".repeat(64),
    sessionStore,
    corpusAccess: corpus,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = (path, role = "") =>
    fetch(url + path, {
      headers: role ? { cookie: `cahier_session=${role}` } : {},
    });
  for (const role of ["", "expired", "reader", "admin"])
    for (const view of pageViews) {
      reads = 0;
      const response = await get(
        `/api/page-data?${new URLSearchParams({ view, id, query: "" })}`,
        role,
      );
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control"), /no-store/);
      const data = await response.json();
      assert.equal(reads, role ? 1 : 0);
      if (!["reader", "admin"].includes(role)) {
        assert.equal(data.access.allowed, false);
        assert.deepEqual(data.seeds, {});
        assert.ok(!JSON.stringify(data).includes("PRIVATE"));
        continue;
      }
      assert.equal(data.access.role, role);
      for (const path of pagePaths(
        view,
        new URLSearchParams(),
        id,
        role === "admin",
      )) {
        assert.equal(data.seeds[path].error, "");
        const legacy = await get(path, role);
        assert.equal(legacy.status, 200);
        assert.deepEqual(data.seeds[path].data, await legacy.json());
      }
      if (view === "reader")
        assert.ok(!JSON.stringify(data).includes("PRIVATE_BODY"));
      if (role === "reader")
        assert.equal(data.seeds["/api/admin/status"], undefined);
    }
  for (const query of [
    "",
    "view=/api/export",
    "view=administration&query[]=bad",
    "view=home&id[]=bad",
    `view=home&query=${"x".repeat(12001)}`,
    `view=reader&id=${"x".repeat(201)}`,
  ])
    assert.equal((await get(`/api/page-data?${query}`, "admin")).status, 400);
  for (const query of ["version=bad", "version=0"]) {
    const body = await (
      await get(
        `/api/page-data?${new URLSearchParams({ view: "reader", id, query })}`,
        "reader",
      )
    ).json();
    assert.match(Object.values(body.seeds)[0].error, /Version/);
  }
  const missing = await (
    await get("/api/page-data?view=reader&id=missing", "reader")
  ).json();
  assert.match(Object.values(missing.seeds)[0].error, /introuvable/);
  for (const query of [
    "path=Sources/atlas.html",
    "path=Sources/protocole.zip&member=protocole.md",
    "path=Sources/",
    "path=missing.md",
  ]) {
    const body = await (
      await get(
        `/api/page-data?${new URLSearchParams({ view: "corpus", query })}`,
        "reader",
      )
    ).json();
    const [path, state] = Object.entries(body.seeds)[0];
    if (query.includes("missing")) assert.match(state.error, /absent/);
    else assert.deepEqual(state.data, await (await get(path, "reader")).json());
  }
});

test("page-data keeps errors local to a seed and handles deployments without a corpus", async (t) => {
  const store = openStore(),
    server = createApp({
      store,
      token: "t".repeat(64),
      privateMode: false,
    }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  for (const query of ["", "path=missing.md"]) {
    const data = await (
      await fetch(
        `http://127.0.0.1:${server.address().port}/api/page-data?${new URLSearchParams({ view: "corpus", query })}`,
      )
    ).json();
    assert.equal(data.access.allowed, true);
    assert.match(Object.values(data.seeds)[0].error, /indisponible/);
  }
});
