import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { documentCatalog } from "../../server/document-catalog.ts";
import { DEMO_CORPUS_FOLDER_ID, corpusUrl } from "../../shared/corpus.ts";
import { createApp } from "../../server/app.ts";

const now = new Date("2026-10-25T21:00Z");
const file = (id, path) => ({
  libraryId: `libfile_${id}`,
  path,
  transportId: `file_${id}`,
  revision: "1",
  bytes: 1,
  modifiedAt: now.toISOString(),
  mime: null,
});
const manifest = (files) => ({
  schema_version: 3,
  folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
  complete: true,
  files,
});

test("published corpus and notes share a private paginated catalog without duplicate or obsolete legacy cards", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const catalog = documentCatalog(store, corpus);
  store.import(
    [
      {
        sourceKey: "library/libfile_a",
        filename: "audit.md",
        content: "# Audit canonique\ntexte-obsolete",
        category: "travaux",
      },
      { sourceKey: "rapport.md", content: "# Ancien rapport" },
      {
        sourceKey: "note.md",
        content: "# Note personnelle\nune observation unique",
      },
    ],
    now,
  );
  store.publish({ now });
  assert.equal(catalog.list().corpus, false);
  assert.equal(catalog.list("observation").total, 1);
  const files = [
    file("a", "audit.md"),
    file("b", "rapport.md"),
    file("c", "Plan_v17.md"),
    file("d", "journal_contacts.md"),
    file("e", "journal_veille.md"),
    file("f", "hypothèse.md"),
    file("g", "Sources/atlas.html"),
    ...Array.from({ length: 25 }, (_, i) =>
      file(`s${i}`, `Sources/pièce_${i}.pdf`),
    ),
  ];
  function publish(m, at = now) {
    const id = corpus.begin(m, at).run.id;
    for (const f of corpus.status(id).missing)
      corpus.received(id, f.libraryId, f, sha("a"));
    corpus.commit(id, m, at);
    corpus.publishDue(at);
    return id;
  }
  const first = publish(manifest(files));
  let scans = 0;
  const prepare = store.db.prepare;
  store.db.prepare = (sql) => {
    if (sql.startsWith("SELECT metadata,sha256,version FROM corpus_entries"))
      scans++;
    return prepare(sql);
  };
  const cards = catalog.all();
  assert.equal(cards.documents.length, files.length + 1);
  assert.equal(cards.revisions, files.length + 1);
  assert.equal(cards.remaining.length, 1);
  assert.equal(cards.corpusFiles, files.length);
  assert.equal(cards.documents[0].title, "Audit canonique");
  assert.equal(cards.documents[0].href, corpusUrl("audit.md", first));
  assert.ok(
    cards.documents
      .find((d) => d.path === "note.md")
      .href.startsWith("/documents/"),
  );
  assert.equal(catalog.list("texte-obsolete").total, 0);
  assert.equal(catalog.list("observation").total, 1);
  assert.equal(catalog.list("PIECE").total, 25);
  for (const [path, category] of [
    ["Plan_v17.md", "plan"],
    ["journal_contacts.md", "correspondance"],
    ["journal_veille.md", "veille"],
    ["hypothèse.md", "hypotheses"],
    ["rapport.md", "sources"],
    ["Sources/atlas.html", "travaux"],
  ])
    assert.equal(
      cards.documents.find((d) => d.path === path).category,
      category,
    );
  assert.equal(catalog.list("", "plan").total, 1);
  assert.equal(catalog.list().documents.length, 24);
  assert.equal(catalog.list("", "", 24).documents.length, 9);
  assert.equal(scans, 1);
  const nextFiles = [...files, file("new", "résultat.md")];
  const next = publish(manifest(nextFiles), new Date(now.getTime() + 1000));
  assert.equal(catalog.list("résultat").documents[0].category, "resultats");
  assert.equal(catalog.all().corpusFiles, nextFiles.length);
  assert.equal(scans, 2);
  assert.equal(corpus.catalog(first).corpusTotal, files.length);
  assert.equal(corpus.catalog(next).corpusTotal, nextFiles.length);
  const server = createApp({
    store,
    token: "a".repeat(32),
    corpusAccess: { corpus, blobs: { get: async () => null } },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${"a".repeat(32)}` };
  assert.equal((await fetch(base + "/api/document-catalog")).status, 401);
  for (const suffix of [
    "?offset=-1",
    "?offset=0.5",
    "?limit=0",
    "?limit=101",
    "?limit=no",
  ])
    assert.equal(
      (await fetch(base + "/api/document-catalog" + suffix, { headers }))
        .status,
      400,
    );
  const response = await (
    await fetch(
      base +
        "/api/document-catalog?q=piece&limit=10&offset=10&category=sources",
      { headers },
    )
  ).json();
  assert.equal(response.total, 25);
  assert.equal(response.documents.length, 10);
  const overview = await (
    await fetch(base + "/api/overview", { headers })
  ).json();
  assert.equal(overview.documents, nextFiles.length + 1);
  assert.equal(overview.corpusFiles, nextFiles.length);
});

test("root archives are excluded consistently from initial and final inventories, while nested ZIPs remain", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const root = file("a", "diagnostic.ZIP"),
    nested = file("b", "Sources/officiel.zip");
  const m = manifest([root, nested]);
  const run = corpus.begin(m, now);
  assert.equal(run.counts.total, 1);
  assert.deepEqual(run.missing, [nested]);
  assert.throws(
    () => corpus.expected(run.run.id, root.libraryId, root),
    /NOT_IN_MANIFEST/,
  );
  corpus.received(run.run.id, nested.libraryId, nested, sha("a"));
  const after = manifest([
    { ...root, transportId: "changed-excluded-archive" },
    nested,
  ]);
  assert.equal(corpus.commit(run.run.id, after, now).files, 1);
  corpus.publishDue(now);
  assert.equal(corpus.find(root.path), null);
  assert.equal(
    corpus.catalog(undefined, "Sources/").files[0].path,
    nested.path,
  );
});
