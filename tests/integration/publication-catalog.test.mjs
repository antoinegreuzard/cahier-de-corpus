import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { publicationCatalog } from "../../server/publication-catalog.ts";
import { createApp } from "../../server/app.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { tick } from "../../server/schedule.ts";

function setup(t) {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const catalog = publicationCatalog(store, true);
  let clock = Date.UTC(2026, 9, 25, 7);
  function save(files) {
    const now = new Date((clock += 1000));
    const m = {
      schema_version: 3,
      folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
      complete: true,
      files: files.map(([id, path, body]) => ({
        libraryId: `libfile_${id}`,
        path,
        transportId: `file_${id}_${sha(body)}`,
        revision: null,
        bytes: Buffer.byteLength(body),
        modifiedAt: now.toISOString(),
        mime: null,
      })),
    };
    const start = corpus.begin(m, now);
    for (const f of start.missing)
      corpus.received(
        start.run.id,
        f.libraryId,
        f,
        sha(files.find(([id]) => `libfile_${id}` === f.libraryId)[2]),
      );
    corpus.commit(start.run.id, m, now);
    return start.run.id;
  }
  function publish(id) {
    corpus.publishNow(id, new Date((clock += 1000)));
  }
  return { store, corpus, catalog, save, publish };
}

test("actual corpus releases join legacy publications, collapse ready batches and omit unchanged releases", (t) => {
  const { store, corpus, catalog, save, publish } = setup(t);
  assert.deepEqual(catalog.list(), { items: [], total: 0 });
  store.import(
    [{ sourceKey: "note.md", content: "# Une note" }],
    new Date("2026-10-24T10:00Z"),
  );
  store.publish({ now: new Date("2026-10-24T18:00Z"), mode: "daily" });
  const legacy = catalog.all()[0];
  assert.equal(legacy.source, "carnet");
  assert.equal(legacy.added, 1);
  assert.equal(catalog.details(legacy.id).items[0].kind, "added");
  store.import([{ sourceKey: "note.md", content: "# Une note\nactualisée" }]);
  store.publish({ now: new Date("2026-10-24T19:00Z") });
  const revised = catalog.all()[0];
  assert.equal(revised.updated, 1);
  assert.equal(catalog.details(revised.id).items[0].previousVersion, 1);
  const a = ["a", "rapport.md", "a"],
    b = ["b", "Sources/original.zip", "b"];
  const intermediate = save([a]);
  const first = save([a, b]);
  assert.equal(catalog.all().length, 2); // Validated is not published.
  publish(first);
  assert.equal(corpus.status(intermediate).run.state, "published");
  assert.equal(catalog.all().length, 3);
  const p = catalog.all()[0];
  assert.equal(p.id, first);
  assert.equal(p.files, 2);
  assert.equal(p.added, 2);
  assert.equal(p.created_at, corpus.status(first).run.published_at);
  assert.equal(p.date, "2026-10-25");
  assert.equal(catalog.details(intermediate), null);
  const second = save([
    ["a", "rapport-renomme.md", "a"],
    ["c", "suivi.md", "c"],
  ]);
  publish(second);
  assert.deepEqual(
    [
      catalog.all()[0].added,
      catalog.all()[0].updated,
      catalog.all()[0].removed,
    ],
    [1, 1, 1],
  );
  const changes = catalog.details(second).items;
  assert.equal(changes.find((c) => c.id === "libfile_a").previousVersion, 1);
  assert.match(
    changes.find((c) => c.id === "libfile_b").href,
    new RegExp(first),
  );
  assert.match(
    changes.find((c) => c.id === "libfile_c").href,
    new RegExp(second),
  );
  store.db
    .prepare("INSERT INTO corpus_pruned_content VALUES (?,?,?)")
    .run(sha("b"), new Date().toISOString(), 1);
  assert.equal(
    catalog.details(second).items.find((c) => c.id === "libfile_b").href,
    null,
  );
  const quiet = save([
    ["a", "rapport-renomme.md", "a"],
    ["c", "suivi.md", "c"],
  ]);
  publish(quiet);
  assert.equal(catalog.all()[0].id, second);
  assert.equal(catalog.all().length, 4);
  assert.equal(catalog.details(quiet).total, 0);
  assert.equal(catalog.list(1, 1).items.length, 1);
  assert.equal(catalog.list(0, 20, first).items[0].id, first);
});

test("late daily releases display their actual Paris date while retaining the scheduled day", (t) => {
  for (const [initial, released, scheduledDay, actualDay] of [
    [
      "2026-10-24T12:00:00Z",
      "2026-10-26T23:30:00Z",
      "2026-10-26",
      "2026-10-27",
    ],
    [
      "2026-03-28T12:00:00Z",
      "2026-03-30T22:30:00Z",
      "2026-03-30",
      "2026-03-31",
    ],
  ]) {
    const store = openStore();
    t.after(() => store.close());
    tick(store, new Date(initial));
    store.import(
      [{ sourceKey: "late.md", content: "# Publication fictive retardée" }],
      new Date(initial),
    );
    const result = tick(store, new Date(released));
    assert.equal(result.date, scheduledDay);
    assert.equal(store.getSetting("lastDailyDate"), scheduledDay);
    const event = publicationCatalog(store).list().items[0];
    assert.equal(event.date, actualDay);
    assert.equal(event.created_at, new Date(released).toISOString());
    assert.equal(tick(store, new Date(released)), null);
    assert.equal(publicationCatalog(store).list().total, 1);
    assert.equal(store.publications()[0].date, scheduledDay);
  }
});

test("summary backfill is atomic, durable across restarts, excludes root ZIPs and pages details without rescanning snapshots", (t) => {
  const { store, catalog, save, publish } = setup(t);
  const files = Array.from({ length: 61 }, (_, i) => [
    String(i),
    `Sources/fichier-${i}.md`,
    `content-${i}`,
  ]);
  const first = save(files);
  publish(first);
  const root = {
    libraryId: "libfile_root",
    path: "diagnostic.ZIP",
    transportId: "file_root",
    revision: null,
    bytes: 1,
    modifiedAt: null,
    mime: null,
  };
  store.db
    .prepare("INSERT INTO corpus_entries VALUES (?,?,?,?,?,?,?)")
    .run(
      first,
      root.libraryId,
      root.path,
      JSON.stringify(root),
      sha(JSON.stringify(root)),
      sha("z"),
      1,
    );
  store.db.exec(
    "CREATE TRIGGER reject_event BEFORE INSERT ON corpus_publication_events BEGIN SELECT RAISE(ABORT,'test abort'); END",
  );
  assert.throws(() => catalog.all(), /test abort/);
  assert.equal(store.getSetting("corpusPublicationsHead"), null);
  store.db.exec("DROP TRIGGER reject_event");
  assert.equal(catalog.all()[0].files, 61);
  const restarted = publicationCatalog(store, true);
  const prepare = store.db.prepare;
  let scans = 0;
  store.db.prepare = (sql) => {
    if (sql.includes("FROM corpus_entries")) scans++;
    return prepare(sql);
  };
  assert.equal(restarted.all()[0].added, 61);
  assert.equal(scans, 0);
  assert.equal(restarted.details(first).items.length, 50);
  assert.equal(restarted.details(first, 50).items.length, 11);
  assert.deepEqual(restarted.details(first, 100).items, []);
  assert.equal(scans, 1);
  assert.ok(restarted.details(first).items.every((c) => c.path !== root.path));
  assert.equal(restarted.details("missing"), null);
});

test("publication feed, details and overview stay private and include the latest real corpus publication", async (t) => {
  const { store, corpus, save, publish } = setup(t);
  const id = save([["a", "rapport.md", "a"]]);
  publish(id);
  const server = createApp({
    store,
    token: "a".repeat(32),
    corpusAccess: { corpus, blobs: { get: async () => null } },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${"a".repeat(32)}` };
  for (const path of [
    "/api/publication-catalog",
    `/api/publication-catalog/${id}`,
  ])
    assert.equal((await fetch(base + path)).status, 401);
  const get = (path) => fetch(base + path, { headers });
  const feed = await (await get("/api/publication-catalog")).json();
  assert.equal(feed.items[0].id, id);
  assert.equal(
    (await (await get(`/api/publication-catalog/${id}`)).json()).items[0].path,
    "rapport.md",
  );
  for (const offset of ["-1", "0.5", "no"])
    assert.equal(
      (await get(`/api/publication-catalog?offset=${offset}`)).status,
      400,
    );
  assert.equal((await get("/api/publication-catalog/missing")).status, 404);
  const overview = await (await get("/api/overview")).json();
  assert.equal(overview.publications, 1);
  assert.equal(overview.latest.id, id);
  assert.deepEqual(await (await get("/api/publications")).json(), []); // Legacy export contract retained.
});
