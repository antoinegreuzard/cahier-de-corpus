import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import {
  contentIndex,
  extractLinks,
  INDEX_LIMITS,
} from "../../server/content-index.ts";
import { createApp } from "../../server/app.ts";
import { denseHtml } from "../helpers/dense-html.mjs";
import { documentCatalog } from "../../server/document-catalog.ts";
import { CORPUS_DATABASE_BUDGET } from "../../server/corpus-retention.ts";
import { readingFixture } from "../helpers/reading-fixture.mjs";
import { zipEntries } from "../helpers/library-bundle.mjs";
import {
  DOCUMENT_COMPLEXITY_LIMITS,
  extractHtmlIndex,
} from "../../server/document-links.ts";
import { inspectCorpusZip, openCorpusZip } from "../../server/corpus-zip.ts";
import { highlightParts } from "../../shared/highlight.ts";
import {
  searchOptions,
  searchParams,
  fileFormat,
  NO_EXTENSION,
  fold,
} from "../../shared/search.ts";
function setup(t) {
  const store = openStore();
  t.after(() => store.close());
  const access = readingFixture(store);
  return { store, access, reading: contentIndex(store, access) };
}
test("format filters use only filename extensions and keep extensionless files searchable", async (t) => {
  const { store, access } = setup(t);
  const paths = [
    "Archives/experiences.v10/assets/tessdata_license",
    "Archives/experiences.v10/.notice",
    "Archives/experiences.v10/README.",
    "Archives/experiences.v10/rapport.MD",
    "Archives/experiences.v10/archive.tar.gz",
    "document.txt",
  ];
  await access.publish(paths.map((path) => [path, "Texte de contrôle."]));
  assert.deepEqual(paths.map(fileFormat), [
    NO_EXTENSION,
    NO_EXTENSION,
    NO_EXTENSION,
    "md",
    "gz",
    "txt",
  ]);
  const catalog = documentCatalog(store, access.corpus);
  const all = catalog.list();
  assert.deepEqual(all.formats, [NO_EXTENSION, "gz", "md", "txt"]);
  assert.equal(all.total, 6);
  const options = searchOptions(new URLSearchParams({ format: NO_EXTENSION }));
  const results = catalog.list("", "", 0, 24, options);
  assert.deepEqual(
    results.documents.map((d) => d.path).sort(),
    paths.slice(0, 3).sort(),
  );
  const corpus = access.corpus.catalog(undefined, "", "", 0, options);
  assert.equal(corpus.total, 3);
  assert.deepEqual(corpus.formats, all.formats);
});
test("persisted revision counts refresh after publication and retention", async (t) => {
  const { store, access } = setup(t);
  const first = await access.publish([["a.md", "initial"]]);
  const original = access.corpus.find("a.md");
  assert.equal(access.corpus.index().revisions, 1);
  await access.publish([["a.md", "updated"]]);
  assert.equal(access.corpus.index().revisions, 2);
  assert.equal(access.corpus.index(first).revisions, 2);
  store.db
    .prepare("INSERT INTO corpus_pruned_content VALUES(?,?,?)")
    .run(original.sha256, new Date().toISOString(), original.bytes);
  store.setSetting("corpusLastPrune", "revision-count-test");
  assert.equal(access.corpus.index().revisions, 1);
});
test("old numeric checkpoints resume as stable IDs without restarting the index", async (t) => {
  const { store, access, reading } = setup(t);
  await access.publish(
    Array.from({ length: 9 }, (_, i) => [`texte${i}.txt`, `Recherche ${i}`]),
  );
  reading.configure(true);
  await reading.step();
  const saved = JSON.parse(store.getSetting("readingIndex"));
  assert.equal(saved.cursor, 8);
  saved.todo = [8];
  store.setSetting("readingIndex", JSON.stringify(saved));
  const resumed = contentIndex(store, access);
  await resumed.step();
  assert.equal(resumed.status().complete, true);
  assert.equal(resumed.status().indexed, 9);
  assert.deepEqual(
    resumed
      .search("Recherche")
      .hits.map((h) => h.path)
      .sort(),
    Array.from({ length: 9 }, (_, i) => `texte${i}.txt`),
  );
});
test("incremental content search is accent-insensitive, bounded and limited to the requested publication", async (t) => {
  const { store, access, reading } = setup(t);
  assert.equal(reading.next(), null);
  assert.deepEqual(reading.search("texte").hits, []);
  reading.configure(true);
  assert.equal((await reading.step()).snapshot, null);
  const first = await access.publish([
    [
      "audit.md",
      "# Étude\ncomparaison singulière [source](Sources/a.txt#preuve)\n[manquant](manquant.md)",
    ],
    ["Sources/a.txt", "une trace distincte"],
    ["atlas.html", '<a href="audit.md">Audit</a><script>alert(1)</script>'],
  ]);
  assert.equal(reading.search("comparaison").hits.length, 0);
  await reading.step();
  assert.equal(reading.status().complete, true);
  assert.equal(reading.next(), null);
  assert.equal(reading.search("singuliere").hits[0].path, "audit.md");
  assert.equal(reading.search('" OR body:* --').hits.length, 0);
  assert.equal(reading.search("!!!").hits.length, 0);
  assert.equal(reading.search("alert").hits.length, 0);
  let reads = 0;
  const get = access.blobs.get;
  access.blobs.get = (...a) => {
    reads++;
    return get(...a);
  };
  await reading.step();
  reading.search("singuliere");
  assert.equal(reads, 0);
  const second = await access.publish(
    [
      ["audit.md", "# Étude\ncomparaison nouvelle"],
      ["Sources/a.txt", "une trace distincte"],
      ["atlas.html", '<a href="audit.md">Audit</a><script>alert(1)</script>'],
    ],
    false,
  );
  await reading.step();
  assert.equal(reading.search("nouvelle").hits.length, 0);
  assert.throws(() => reading.search("nouvelle", second), /NOT_PUBLISHED/);
  access.corpus.publishNow(second);
  await reading.step();
  await reading.step();
  assert.equal(reads, 1);
  assert.equal(reading.search("nouvelle").hits.length, 1);
  assert.equal(reading.search("singuliere", first).hits.length, 0);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM reading_content").get().n,
    3,
  );
  const resumed = contentIndex(store, access);
  assert.equal(resumed.status().cursor, 3);
  await resumed.step();
  assert.equal(reads, 1);
  const options = searchOptions(
    new URLSearchParams({ scope: "content", format: "md", sort: "recent" }),
  );
  const catalog = documentCatalog(store, access.corpus).list(
    "nouvelle",
    "",
    0,
    24,
    options,
    resumed,
  );
  assert.equal(catalog.total, 1);
  assert.match(catalog.documents[0].excerpt, /nouvelle/);
  assert.match(catalog.documents[0].href, /highlight=nouvelle/);
  assert.equal(
    documentCatalog(store, access.corpus).list(
      "",
      "",
      0,
      24,
      { ...options, folder: "Sources/", format: "txt", sort: "size" },
      resumed,
    ).total,
    1,
  );
});
test("content search requires every term beyond eight words and preserves long tokens", async (t) => {
  const { access, reading } = setup(t);
  const eight = "alpha bêta gamma delta epsilon zeta eta theta";
  const prefix = "x".repeat(80);
  await access.publish([
    ["eight.txt", eight],
    ["nine.txt", `${eight} iota`],
    ["short-token.txt", prefix],
    ["long-token.txt", `${prefix}y`],
  ]);
  reading.configure(true);
  await reading.step();
  const paths = (q) =>
    reading
      .search(q)
      .hits.map((hit) => hit.path)
      .sort();
  assert.deepEqual(paths(eight), ["eight.txt", "nine.txt"]);
  assert.deepEqual(
    paths("ALPHA beta gamma delta epsilon zeta eta theta iota"),
    ["nine.txt"],
  );
  assert.deepEqual(paths(`${eight} introuvable`), []);
  assert.deepEqual(paths(`${prefix}y`), ["long-token.txt"]);
  assert.deepEqual(paths(`${prefix}z`), []);
  const fullQuery = "alpha ".repeat(49) + "absent";
  assert.equal(fullQuery.length, 300);
  assert.deepEqual(paths(fullQuery), []);
  assert.equal(reading.search(`${eight} introuvable`).capped, false);
});

test("related documents preserve snapshot paths, backlinks, unavailable and removed originals", async (t) => {
  const { store, access, reading } = setup(t);
  reading.configure(true);
  const source =
    "# Audit\n[a](Sources/a.txt#preuve) [folder](Sources/) [absent](absent.txt) [copy](/corpus?path=Sources%2Fa.txt)";
  const first = await access.publish([
    ["audit.md", source],
    ["Sources/a.txt", "[audit](../audit.md)"],
    ["retire.txt", "old"],
  ]);
  await reading.step();
  let links = reading.relations("audit.md", first);
  assert.equal(links.outgoing[0].state, "available");
  assert.equal(links.outgoing[0].fragment, "preuve");
  assert.equal(links.outgoing[1].state, "available");
  assert.equal(links.outgoing[2].state, "missing");
  assert.equal(links.incoming[0].path, "Sources/a.txt");
  assert.equal(links.analyzed, true);
  const second = await access.publish([
    ["audit.md", source + " [retiré](retire.txt)"],
    ["Sources/a.txt", "[audit](../audit.md)"],
  ]);
  await reading.step();
  await reading.step();
  links = reading.relations("audit.md", second);
  assert.equal(links.outgoing.at(-1).state, "removed");
  assert.match(links.outgoing[0].href, new RegExp(second));
  assert.equal(reading.relations("absent.txt", second).analyzed, false);
  const file = access.corpus.find("Sources/a.txt");
  store.db
    .prepare("DELETE FROM corpus_blobs WHERE key=?")
    .run(`sha256/${file.sha256}`);
  assert.equal(reading.relations("audit.md").outgoing[0].state, "unavailable");
  const remoteOriginals = new Set([`sha256/${file.sha256}`]);
  access.hasOriginal = (key) => remoteOriginals.has(key);
  assert.equal(reading.relations("audit.md").outgoing[0].state, "available");
  remoteOriginals.clear();
  assert.equal(reading.relations("audit.md").outgoing[0].state, "unavailable");
  store.db
    .prepare("INSERT INTO corpus_pruned_content VALUES(?,?,?)")
    .run(file.sha256, new Date().toISOString(), file.bytes);
  assert.equal(reading.relations("audit.md").outgoing[0].state, "pruned");
});
test("partial large texts, daily and storage budgets stop safely and resume without rereading unchanged originals", async (t) => {
  const { store, access, reading } = setup(t);
  await access.publish([
    ["a.txt", "prefix " + "a".repeat(INDEX_LIMITS.fileBytes) + " secret-tail"],
  ]);
  reading.configure(true);
  await reading.step();
  assert.equal(reading.status().partial, 1);
  assert.equal(reading.search("secret-tail").hits.length, 0);
  assert.equal(reading.status().bytes, INDEX_LIMITS.fileBytes);
  const saved = JSON.parse(store.getSetting("readingIndex"));
  saved.writes = INDEX_LIMITS.dailyWrites;
  store.setSetting("readingIndex", JSON.stringify(saved));
  const resumed = contentIndex(store, access);
  await resumed.step();
  assert.equal(resumed.status().paused, "daily-budget");
  assert.ok(resumed.next() > Date.now());
  await resumed.step(new Date(Date.now() + 86400000));
  assert.equal(resumed.status().paused, "");
  assert.equal(resumed.status().cursor, 1);
  resumed.configure(false);
  assert.equal(resumed.next(), null);
  assert.equal((await resumed.step()).enabled, false);
  await access.publish([["a.txt", "new content"]]);
  const full = contentIndex(store, access, () => CORPUS_DATABASE_BUDGET);
  full.configure(true);
  await full.step();
  await full.step();
  assert.equal(full.status().paused, "storage-budget");
  assert.equal(full.next(), null);
});
test("instance index limits govern storage and daily indexing", async (t) => {
  const { store, access } = setup(t);
  await access.publish([["a.txt", "Texte de contrôle"]]);
  const limits = {
    ...INDEX_LIMITS,
    textBytes: 2,
    dailyReads: 300,
    dailyWrites: 200,
  };
  const reading = contentIndex(store, access, undefined, { limits });
  reading.configure(true);
  assert.equal((await reading.step()).paused, "storage-budget");
  const saved = JSON.parse(store.getSetting("readingIndex"));
  saved.reads = limits.dailyReads;
  saved.paused = "";
  store.setSetting("readingIndex", JSON.stringify(saved));
  const restarted = contentIndex(store, access, undefined, { limits });
  assert.equal((await restarted.step()).paused, "daily-budget");
  assert.equal(restarted.status().indexed, 0);
});
for (const reads of ["accepted", "refused"])
  test(`a daily quota of the provider pauses the index until the next day only, reads ${reads}`, async (t) => {
    const { store, access, reading } = setup(t);
    await access.publish([["a.txt", "Texte de contrôle"]]);
    reading.configure(true);
    // The text is written, then its checkpoint is refused.
    store.db.exec(`CREATE TRIGGER quota BEFORE UPDATE ON settings
      WHEN NEW.key='readingIndex' AND json_extract(NEW.value,'$.indexed')=1
      BEGIN SELECT RAISE(ABORT, 'Exceeded allowed rows written'); END;
      CREATE TRIGGER quota_after BEFORE UPDATE ON settings
      WHEN NEW.key='readingIndex' AND json_extract(NEW.value,'$.paused')<>''
      BEGIN SELECT RAISE(ABORT, 'Exceeded allowed rows written'); END`);
    const { getSetting, setSetting } = store;
    if (reads === "refused")
      store.setSetting = (...args) => {
        try {
          return setSetting(...args);
        } catch (error) {
          store.getSetting = () => {
            throw Error("Exceeded allowed rows read");
          };
          throw error;
        }
      };
    await assert.rejects(
      reading.step(new Date("2026-10-25T18:00:00Z")),
      /rows written/,
    );
    Object.assign(store, { getSetting, setSetting });
    store.db.exec("DROP TRIGGER quota; DROP TRIGGER quota_after");
    const next = Date.parse("2026-10-26T00:01:00Z");
    assert.equal(reading.status().paused, "daily-budget");
    assert.equal(reading.next(), next);
    const resumed = await reading.step(new Date(next));
    assert.equal(resumed.paused, "");
    assert.equal(resumed.indexed, 1);
    assert.equal(reading.search("contrôle").hits.length, 1);
  });
test("missing blobs, concurrent batches and index errors leave a resumable checkpoint", async (t) => {
  const { store, access, reading } = setup(t);
  await access.publish([["a.md", "hello"]]);
  reading.configure(true);
  const get = access.blobs.get;
  let release;
  access.blobs.get = async () => {
    await new Promise((r) => (release = r));
    return null;
  };
  const pending = reading.step();
  await new Promise((r) => setImmediate(r));
  assert.equal((await reading.step()).cursor, 0);
  release();
  await pending;
  assert.equal(reading.status().paused, "original-unavailable");
  assert.equal(reading.status().cursor, 0);
  access.blobs.get = async () => {
    throw Error("private error");
  };
  reading.configure(true);
  await reading.step();
  assert.equal(reading.status().paused, "index-error");
  assert.equal(
    JSON.stringify(reading.status()).includes("private error"),
    false,
  );
  access.blobs.get = get;
  reading.configure(true);
  await reading.step();
  assert.equal(reading.status().complete, true);
  assert.ok(store.getSetting("readingIndex"));
});
test("complex documents become partial without pausing later indexing", async (t) => {
  const { access, reading } = setup(t);
  const diagnostics = t.mock.method(console, "error", () => {});
  await access.publish([
    ["a-deep.md", ">".repeat(20_000) + " hidden"],
    ["a-dense.html", denseHtml + `<p><a href="b-searchable.md">dense`],
    ["b-searchable.md", "ordinary searchable content"],
  ]);
  reading.configure(true);
  await reading.step();
  assert.equal(reading.status().complete, true);
  assert.equal(reading.status().paused, "");
  assert.equal(reading.status().partial, 1);
  assert.equal(reading.search("searchable").hits[0].path, "b-searchable.md");
  assert.equal(reading.relations("a-deep.md").partial, true);
  // HTML too dense for a tree keeps its links.
  assert.equal(reading.relations("a-dense.html").partial, false);
  assert.deepEqual(
    reading.relations("a-dense.html").outgoing.map(({ path }) => path),
    ["b-searchable.md"],
  );
  assert.deepEqual(
    diagnostics.mock.calls.map((call) => call.arguments),
    [["READING_INDEX_LINK_EXTRACTION_FAILED"]],
  );
});
test("content endpoints require sessions; maintenance requires admin and rejects cross-origin requests", async (t) => {
  const { store, access, reading } = setup(t);
  await access.publish([["a.md", "# privé\nneedle"]]);
  access.reading = reading;
  access.scheduleReading = async () => {};
  const app = createApp({
    store,
    token: "a".repeat(32),
    viewerToken: "b".repeat(32),
    corpusAccess: access,
  });
  const server = app.listen(0);
  await once(server, "listening");
  t.after(() => new Promise((r) => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(origin + path, options);
  for (const path of [
    "/api/search-index",
    "/api/corpus/relations?path=a.md",
    "/api/document-catalog?scope=content&q=needle",
  ])
    assert.equal((await request(path)).status, 401);
  const login = await request("/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "b".repeat(32) }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await request("/api/admin/search-index", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: '{"action":"enable"}',
      })
    ).status,
    401,
  );
  const headers = {
    authorization: `Bearer ${"a".repeat(32)}`,
    "content-type": "application/json",
  };
  assert.equal(
    (
      await request("/api/admin/search-index", {
        method: "POST",
        headers: { ...headers, origin: "https://evil.test" },
        body: '{"action":"enable"}',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/api/admin/search-index", {
        method: "POST",
        headers,
        body: '{"action":"bad"}',
      })
    ).status,
    400,
  );
  for (const action of ["enable", "step"])
    assert.equal(
      (
        await request("/api/admin/search-index", {
          method: "POST",
          headers,
          body: JSON.stringify({ action }),
        })
      ).status,
      200,
    );
  const result = await request("/api/corpus?q=needle&scope=content", {
    headers: { cookie },
  });
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.equal((await result.json()).total, 1);
  const related = await request("/api/corpus/relations?path=a.md", {
    headers: { cookie },
  });
  assert.equal((await related.json()).analyzed, true);
  assert.equal(
    (
      await request("/api/corpus/relations?path=a.md&snapshot=unknown", {
        headers: { cookie },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await request("/api/corpus?scope=content&snapshot=unknown", {
        headers: { cookie },
      })
    ).status,
    404,
  );
  assert.equal(
    (await request("/api/search-index", { headers: { cookie } })).status,
    200,
  );
});
test("the clock stops a document whose cost was underestimated", (t) => {
  const body = "a & [b](b.md)\n".repeat(20);
  let now = 0;
  t.mock.method(performance, "now", () => (now += 1_000));
  assert.deepEqual(extractLinks(body.slice(0, 13)), ["b.md"]);
  assert.throws(() => extractLinks(body), /DOCUMENT_LINK_COMPLEXITY_LIMIT/);
});
test("link and highlighting parsers treat hostile text as data and cap work", () => {
  assert.deepEqual(
    extractLinks(
      "[réf][p]\n\n[p]: <Sources/protocole (1).md>\n\n```md\n[faux](ignored.md)\n```",
    ),
    ["Sources/protocole (1).md"],
  );
  assert.deepEqual(extractLinks("[ancien](/#/corpus?path=source.md)"), [
    "/#/corpus?path=source.md",
  ]);
  assert.deepEqual(
    extractLinks(
      "[a](https://evil.test) [b](data:x) [c](#local) [d](../source.md)",
    ),
    ["../source.md"],
  );
  assert.deepEqual(extractLinks('<a href="x.md?a=1&amp;b=2">x</a>', true), [
    "x.md?a=1&b=2",
  ]);
  assert.equal(
    extractLinks(
      Array.from({ length: 300 }, (_, i) => `[x](${i}.md)`).join(" "),
    ).length,
    256,
  );
  // These inputs took from seconds to minutes when parsed.
  for (const marker of [">", "- ", "1. ", "> - "])
    assert.throws(
      () => extractLinks(marker.repeat(50_000) + "x"),
      /DOCUMENT_LINK_COMPLEXITY_LIMIT/,
    );
  // Each of these is quadratic. A lower budget shows the bound sooner.
  const { parserSteps, milliseconds } = DOCUMENT_COMPLEXITY_LIMITS;
  // A slow machine must not decide what these tests accept or refuse.
  DOCUMENT_COMPLEXITY_LIMITS.milliseconds = Infinity;
  DOCUMENT_COMPLEXITY_LIMITS.parserSteps = 2 ** 25;
  try {
    for (const body of [
      // A line without its marker continues a quote or item: the parser goes
      // back to the start of the paragraph, wherever those lines are.
      "> a\n" + "b\n".repeat(20_000),
      "- a\n" + "b\n".repeat(20_000),
      "> a\nb\n".repeat(10_000),
      "> a\n".repeat(10_000) + "b\n".repeat(10_000),
      "> a\n" + "> 2. b\nb\n".repeat(10_000),
      // Closing a quote or a nested list, and an underlined heading, copy all
      // that precedes; a link or image copies what it contains.
      "> a\n\n".repeat(20_000),
      "- > a\n".repeat(20_000),
      "- a\n  - b\n".repeat(20_000),
      "b\n---\n".repeat(20_000),
      "![".repeat(2_000) + "](b)".repeat(2_000),
      "[".repeat(20_000) + "]".repeat(20_000),
      "[a]: b\n".repeat(2_000) + "\n" + "[c]".repeat(40_000),
      // An opening without its end is searched for up to the end of the text.
      "a <!-- ".repeat(20_000),
      "``\\".repeat(20_000),
      "[a]: x\n\n" + "[a](b (".repeat(20_000),
      "a" + "<?".repeat(1_000) + "a\n".repeat(20_000),
      "[".repeat(2_000) + "\t".repeat(50_000) + "]".repeat(2_000),
      // A code or HTML block hides the line that closed the quote.
      ">\n<p\n\n".repeat(20_000),
      ">a\n```\n```\n".repeat(20_000),
      // So do the blank lines of a block that is never closed.
      ...["```", "<?"].map(
        (opening) =>
          "- ".repeat(16) +
          "a\n" +
          " ".repeat(32) +
          opening +
          "\n".repeat(50_000),
      ),
      // Every label is read again, here and for the tree.
      "![".repeat(500) + "a ".repeat(20_000) + "]()".repeat(500),
      // Every line, even blank, goes through all the open lists.
      Array.from(
        { length: 20 },
        (_, i) => " ".repeat(32 * i) + "- ".repeat(16) + "a\n",
      ).join("") + "\n".repeat(200_000),
      "- ".repeat(16) + "a\n" + "\n".repeat(200_000),
    ])
      assert.throws(
        () => extractLinks(body),
        /DOCUMENT_LINK_COMPLEXITY_LIMIT/,
        body.slice(0, 20),
      );
  } finally {
    DOCUMENT_COMPLEXITY_LIMITS.parserSteps = parserSteps;
  }
  for (const body of [
    "> a\n" + "b\n".repeat(2_000),
    "> a\nb\n\n".repeat(1_000),
    "- a\n  - b\n".repeat(1_000),
    "- a\n  b\n".repeat(5_000),
    "> a\n".repeat(5_000),
    "Titre\n---\n".repeat(1_000),
    // Tables of numbers in a JSON file took more than twenty seconds.
    "[1,2],".repeat(40_000) + "\n",
    "a [r] & <b\n".repeat(20_000),
    '[a]: b "' + "&&\\*".repeat(50_000) + '"\n',
    // Long lists and transcripts keep their links.
    "1. Fiche du témoin\n   - cote A\n".repeat(5_000) + "\n",
    "- Fiche du témoin et sa description\n  - cote A\n".repeat(3_000) + "\n",
    "- Question du témoin\nsuite de la réponse\n".repeat(5_000) + "\n",
  ])
    assert.deepEqual(extractLinks(body + "\n[x](x.md)"), ["x.md"]);
  DOCUMENT_COMPLEXITY_LIMITS.milliseconds = milliseconds;
  // An unclosed run of backticks, as in LaTeX quotes, hides no link.
  assert.deepEqual(
    extractLinks("Le ``corpus'' [défini ici](def.md), puis `ls`."),
    ["def.md"],
  );
  assert.deepEqual(extractLinks("un ``seul` puis [x](a.md) et `y`"), []);
  // Read without a tree, dense HTML gives the same text and links.
  const page =
    `<title>T &amp; t</title><p>soci&eacute;t&eacute;<p>mus<b>é</b>e` +
    `<ul><li>un<li><a href="a.md">deux</a></ul><img src=b.png>` +
    `<script>"<a href=c.md>"</script><style>d{}</style><textarea><i></textarea>` +
    `<template>e<a href=f.md></template><noscript><a href=g.md></noscript>fin`;
  assert.deepEqual(extractHtmlIndex(page), {
    text: "T & t société musée un deux <i>fin",
    links: ["a.md", "b.png"],
  });
  assert.deepEqual(extractHtmlIndex(page + denseHtml), {
    text: "T & t société musée un deux <i>fin" + " x".repeat(4_000),
    links: ["a.md", "b.png"],
  });
  assert.deepEqual(extractLinks(denseHtml + page, true), ["a.md", "b.png"]);
  for (const [start, expected] of [
    // SVG elements can close themselves.
    ["<svg><style/><path d=M0 /></svg>", "fin"],
    ["<svg><title/><script/></svg>", "fin"],
    ["<math><style/></math>", "fin"],
    // HTML ones cannot.
    ["<style/>a</style>", "fin"],
    // A stray end tag does not reveal hidden text.
    ["<template></script>a<a href=b.md></template>", "fin"],
  ])
    for (const dense of ["", denseHtml])
      assert.deepEqual(
        extractHtmlIndex(start + "<p>fin <a href=c.md></a>" + dense),
        { text: expected + (dense && " x".repeat(4_000)), links: ["c.md"] },
        start,
      );
  // Ordinary markup stays within the bound, however dense or nested it is.
  const colours = Array.from(
    { length: 16 },
    (_, i) => `<p><font color=#${i + 10}>message `,
  ).join("");
  for (const body of ["a<b>", "<div>", "<table><td>", "<p>x", colours])
    assert.deepEqual(
      extractLinks(
        '<a href="x.md">x</a>' + body.repeat((250 * 1024) / body.length),
        true,
      ),
      ["x.md"],
    );
  // Sorting accents is quadratic too, in every search and index.
  const started = performance.now();
  assert.equal(fold("É" + "\u0301\u0316".repeat(100_000) + "t\u0301É"), "ete");
  assert.equal(fold("e" + "\u0301".repeat(5_000_000)), "e");
  assert.ok(performance.now() - started < 2_000);
  assert.throws(
    () => extractLinks("a\n\n".repeat(DOCUMENT_COMPLEXITY_LIMITS.nodes / 2)),
    /DOCUMENT_LINK_COMPLEXITY_LIMIT/,
  );
  assert.deepEqual(extractLinks("*a_ ".repeat(8000) + "\n\n**[x](x.md)**"), [
    "x.md",
  ]);
  assert.deepEqual(extractLinks("- ".repeat(200) + "\n\n[x](x.md)"), ["x.md"]);
  const parts = highlightParts("Étude <script>abc</script> étude", "etude abc");
  assert.equal(
    parts.map((p) => p.text).join(""),
    "Étude <script>abc</script> étude",
  );
  assert.deepEqual(
    parts.filter((p) => p.marked).map((p) => p.text),
    ["Étude", "abc", "étude"],
  );
  assert.deepEqual(highlightParts("unchanged", ""), [
    { text: "unchanged", marked: false },
  ]);
  assert.equal(
    highlightParts("😀 abcde", "abc bcde").filter((p) => p.marked)[0].text,
    "abcde",
  );
  assert.equal(
    searchParams("offset=-8&sort=bad&scope=oops").get("offset"),
    "0",
  );
  assert.equal(searchParams("offset=Infinity").get("offset"), "20000");
});
test("ZIP inspection reuses central-directory chunks and preserves exact member content", async (t) => {
  const { access } = setup(t);
  const zip = zipEntries(
    Array.from({ length: 1200 }, (_, i) => [
      `pieces/trace${i}.txt`,
      Buffer.from(`original ${i}`).toString("base64"),
    ]),
  );
  await access.publish([["Sources/officielle.zip", zip]]);
  const get = access.blobs.get;
  let reads = 0;
  access.blobs.get = (...a) => {
    reads++;
    return get(...a);
  };
  const result = await inspectCorpusZip(
    access,
    access.corpus.find("Sources/officielle.zip"),
    "pieces/trace1199.txt",
  );
  assert.equal(result.members.length, 1200);
  assert.equal(result.content.toString(), "original 1199");
  assert.ok(reads < 20, `${reads} blob reads`);
});
test("ZIP sessions reject declared oversize members before extraction", async (t) => {
  const { access } = setup(t);
  const zip = zipEntries([
    ["piece.txt", Buffer.from("ordinary content").toString("base64")],
  ]);
  await access.publish([["Sources/session.zip", zip]]);
  const get = access.blobs.get;
  let reads = 0;
  access.blobs.get = (...args) => {
    reads++;
    return get(...args);
  };
  const archive = await openCorpusZip(
    access,
    access.corpus.find("Sources/session.zip"),
  );
  try {
    const indexedReads = reads;
    await assert.rejects(
      archive.read("piece.txt", 1),
      /ARCHIVE_PREVIEW_UNAVAILABLE/,
    );
    assert.equal(reads, indexedReads);
    assert.equal(
      (await archive.read("piece.txt")).toString(),
      "ordinary content",
    );
  } finally {
    archive.close();
  }
});

test("identical bytes in HTML and text retain their own parsing and searchable format", async (t) => {
  const { access, reading } = setup(t);
  const body = '<a href="target.md">secretmarker</a>';
  await access.publish([
    ["a.html", body],
    ["b.txt", body],
    ["c.txt", body],
  ]);
  reading.configure(true);
  await reading.step();
  assert.equal(reading.status().cursor, 3);
  assert.equal(reading.status().indexed, 2);
  assert.deepEqual(
    reading
      .search("secretmarker")
      .hits.map((h) => h.path)
      .sort(),
    ["b.txt", "c.txt"],
  );
  assert.equal(reading.relations("a.html").outgoing[0].path, "target.md");
});
test("references do not describe later additions as removals and preserve explicit snapshots and ZIP members", async (t) => {
  const { access, reading } = setup(t);
  reading.configure(true);
  const body = "[future](future.txt) [racine](/Corpus/)";
  const first = await access.publish([["audit.md", body]]);
  await reading.step();
  const second = await access.publish([
    ["audit.md", body],
    ["future.txt", "future content"],
    [
      "link.md",
      `[old](/corpus?path=audit.md&snapshot=${first}) [member](/corpus?path=Sources%2Fa.zip&snapshot=${first}&member=piece.md)`,
    ],
  ]);
  await reading.step();
  assert.equal(
    reading.relations("audit.md", first).outgoing[0].state,
    "missing",
  );
  assert.equal(
    reading.relations("audit.md", first).outgoing[1].state,
    "available",
  );
  assert.equal(
    reading.relations("audit.md", second).outgoing[0].state,
    "available",
  );
  const links = reading.relations("link.md", second).outgoing;
  assert.match(links[0].href, new RegExp(first));
  assert.equal(links[0].state, "available");
  assert.match(links[1].href, /member=piece.md/);
  assert.equal(links[1].member, "piece.md");
  assert.equal(reading.relations("audit.md", second).incoming.length, 0);
});

test("references match stored paths whatever the form of their accents", async (t) => {
  const { access, reading } = setup(t);
  reading.configure(true);
  const forms = ["NFC", "NFD"];
  // The folder and the file name of one path may use different forms.
  const paths = forms.flatMap((folder) =>
    forms.map(
      (name) =>
        `${`Séries-${folder}`.normalize(folder)}/${`relevé-${name}.md`.normalize(name)}`,
    ),
  );
  const stable = (path) => path.normalize("NFC");
  const old = "ancienne-pièce.md";
  // Both the Kelvin sign and a mixed path are found when written the same way.
  const kelvin = "300\u212a.md";
  const mixed = `${"Été".normalize("NFD")}/${"ôté.md".normalize("NFC")}`;
  const links = forms.flatMap((form) => [
    ...paths.map((path) => `[pièce](${path.normalize(form)})`),
    `[route](/corpus?path=${encodeURIComponent(paths[0].normalize(form))})`,
    `[dossier](${paths[2].split("/")[0].normalize(form)}/)`,
    `[ancienne](${old.normalize(form)})`,
    `[absente](jamais-publiée.md)`.normalize(form),
  ]);
  const files = [
    ...paths.map((path, i) => [
      path,
      `texte ${i} [retour](${"../é.md".normalize(forms[i % 2])})`,
    ]),
    [kelvin, "température"],
    ["exact.md", `[kelvin](${kelvin}) [kelvin](300K.md) [retiré](${mixed})`],
  ];
  const entry = "é.md".normalize("NFD");
  const first = await access.publish([
    [entry, links.join(" ")],
    ...files,
    [old.normalize("NFD"), "ancienne"],
    [mixed, "retiré"],
  ]);
  while (!reading.status().complete) await reading.step();
  const second = await access.publish([[entry, links.join(" ")], ...files]);
  while (!reading.status().complete) await reading.step();
  for (const form of forms) {
    const relations = reading.relations("é.md".normalize(form), second);
    assert.equal(relations.analyzed, true);
    const states = relations.outgoing.map(({ path, state }) => [
      stable(path),
      state,
    ]);
    // Both spellings of a link give the same result.
    assert.deepEqual(states.slice(0, states.length / 2), [
      ...paths.map((path) => [stable(path), "available"]),
      [stable(paths[0]), "available"],
      ["Séries-NFD/", "available"],
      [old, "removed"],
      ["jamais-publiée.md", "missing"],
    ]);
    assert.deepEqual(
      states.slice(states.length / 2),
      states.slice(0, states.length / 2),
    );
    assert.deepEqual(
      relations.incoming.map(({ path }) => path).sort(),
      [...paths].sort(),
    );
    for (const path of paths) {
      const { incoming, outgoing } = reading.relations(path.normalize(form));
      assert.deepEqual(
        incoming.map((source) => source.path),
        [entry],
      );
      assert.equal(outgoing[0].state, "available");
      const file = access.corpus.find(path.normalize(form), first);
      assert.equal(file.path, path, "le chemin enregistré ne change pas");
    }
    assert.equal(access.corpus.find("jamais-publiée.md".normalize(form)), null);
    const folder = access.corpus.catalog(
      undefined,
      "Séries-NFD/".normalize(form),
    );
    assert.equal(folder.total, 2);
  }
  assert.deepEqual(
    reading.relations("exact.md").outgoing.map(({ state }) => state),
    ["available", "available", "removed"],
  );
  assert.equal(access.corpus.find(kelvin).path, kelvin);
  assert.equal(access.corpus.find("300K.md").path, kelvin);
});

test("references read the paths of each cited publication once", async (t) => {
  const { store, access, reading } = setup(t);
  reading.configure(true);
  const decomposed = "é.md".normalize("NFD");
  const runs = [];
  for (let i = 0; i < 9; i++)
    runs.push(await access.publish([[decomposed, `version ${i}`]]));
  const links = Array.from({ length: 5 }, (_, i) =>
    runs.map((snapshot) => [
      `[présent](/corpus?${new URLSearchParams({ path: "é.md", snapshot, fragment: `p${i}` })})`,
      `[absent](/corpus?${new URLSearchParams({ path: `à-${i}.md`, snapshot })})`,
    ]),
  ).flat(2);
  await access.publish([["source.md", links.join(" ")]]);
  while (!reading.status().complete) await reading.step();
  const prepare = t.mock.method(store.db, "prepare");
  const { outgoing } = reading.relations("source.md");
  assert.deepEqual(
    outgoing.map(({ state }) => state),
    links.map((_, i) => (i % 2 ? "missing" : "available")),
  );
  const scans = prepare.mock.calls.filter(({ arguments: [sql] }) =>
    sql.includes("path GLOB"),
  );
  assert.equal(scans.length, runs.length);
});

const utf16 = (text) => Buffer.from(`\ufeff${text}`, "utf16le");
test("UTF-16 texts are found and a damaged text never passes for complete", async (t) => {
  const { access, reading } = setup(t);
  await access.publish([
    ["petit.txt", utf16("Comparaison singulière")],
    ["page.html", utf16('<a href="petit.txt">suite</a>')],
    ["nul.txt", "Avant\0Après [suite](petit.txt)"],
    ["latin.txt", Buffer.from("Relevé côtier", "latin1")],
    ["saut.txt", "Première page\fDeuxième page"],
  ]);
  reading.configure(true);
  await reading.step();
  const paths = (q) => reading.search(q).hits.map(({ path }) => path);
  assert.deepEqual(paths("singuliere"), ["petit.txt"]);
  assert.deepEqual(paths("deuxieme"), ["saut.txt"]);
  assert.equal(reading.status().complete, true);
  assert.equal(reading.status().partial, 2);
  assert.equal(reading.search("AvantAprès").hits[0].partial, true);
  assert.equal(reading.search("singuliere").hits[0].partial, false);
  for (const path of ["nul.txt", "latin.txt"])
    assert.deepEqual(reading.relations(path).coverage.outgoing, [
      "text-encoding",
    ]);
  assert.deepEqual(
    reading
      .relations("petit.txt")
      .incoming.map(({ path }) => path)
      .sort(),
    ["nul.txt", "page.html"],
  );
});
// The checkpoint an earlier version left.
function outdate(store, changes = {}) {
  const saved = JSON.parse(store.getSetting("readingIndex"));
  delete saved.reading;
  store.setSetting("readingIndex", JSON.stringify({ ...saved, ...changes }));
}
// The rows of an earlier version, which read every text as UTF-8.
function misread({ store, access }, files) {
  for (const [path, body] of files) {
    const { id } = store.db
      .prepare("SELECT id FROM reading_content WHERE sha=?")
      .get(access.corpus.find(path).sha256);
    store.db
      .prepare("UPDATE reading_content SET links='[]',partial=0 WHERE id=?")
      .run(id);
    store.db
      .prepare("UPDATE reading_fts SET body=? WHERE rowid=?")
      .run(Buffer.from(body).toString("utf8"), id);
  }
  store.db
    .prepare(
      "UPDATE settings SET value=json_set(value,'$.partial',(SELECT count(*) FROM reading_content WHERE partial>0)) WHERE key='readingIndex'",
    )
    .run();
  outdate(store);
}
async function prepared(t, files) {
  const context = setup(t);
  await context.access.publish(files);
  context.reading.configure(true);
  while (!context.reading.status().complete) await context.reading.step();
  return context;
}
// Runs the steps an instance would schedule, before the given end if any.
async function settle(
  reading,
  now = new Date("2030-07-01T10:00:00Z"),
  end = Infinity,
) {
  const { now: actual } = Date;
  let time = now.getTime();
  Date.now = () => time;
  try {
    for (let steps = 0; steps < 200; steps++) {
      const due = reading.next();
      if (due === null || due >= end) return;
      time = due;
      await reading.step(new Date(time));
    }
  } finally {
    Date.now = actual;
  }
  assert.fail("The index did not settle.");
}
test("contents an earlier version misread are indexed again once", async (t) => {
  const files = [
    ...Array.from({ length: 70 }, (_, i) => [
      `ancien${i}.txt`,
      utf16(`Comparaison numéro ${i}`),
    ]),
    ["page.html", utf16('<a href="ancien0.txt">suite</a>')],
    ["latin.html", Buffer.from("<p>Relevé côtier</p>", "latin1")],
    ["nul.txt", "Avant\0Après"],
    ["marque.txt", Buffer.from("Mesure boréale", "utf16le")],
    ["octet.html", "x"],
    ["vide.html", ""],
    ["simple.html", "<p>Sans lien</p>"],
    ["simple.txt", "Texte ordinaire"],
  ];
  const context = await prepared(t, files);
  const { store, access, reading } = context;
  const before = reading.status();
  assert.equal(before.partial, 3);
  misread(context, files.slice(0, 74));

  const upgraded = contentIndex(store, access);
  assert.equal(upgraded.status().partial, 0);
  assert.equal(upgraded.search("comparaison").hits.length, 0);
  const get = t.mock.method(access.blobs, "get");
  await upgraded.step();
  // A restart in the middle keeps the progress.
  const resumed = contentIndex(store, access);
  await settle(resumed);
  assert.equal(get.mock.callCount(), 76);
  assert.equal(resumed.search("comparaison").hits.length, 70);
  assert.equal(resumed.search("AvantAprès").hits[0].partial, true);
  assert.equal(resumed.search("ordinaire").hits.length, 1);
  assert.deepEqual(
    resumed.relations("ancien0.txt").incoming.map(({ path }) => path),
    ["page.html"],
  );
  assert.deepEqual(resumed.relations("latin.html").coverage.outgoing, [
    "text-encoding",
  ]);
  const { indexed, partial, bytes, total, cursor } = resumed.status();
  assert.deepEqual(
    { indexed, partial, bytes, total, cursor },
    {
      indexed: before.indexed,
      partial: before.partial,
      bytes: before.bytes,
      total: 78,
      cursor: 78,
    },
  );
  assert.equal(resumed.next(), null);
});
test("the check of an earlier index survives a long failure of the originals", async (t) => {
  const files = [
    ["absent.txt", Buffer.from("Relevé absent", "latin1")],
    ["illisible.txt", utf16("Comparaison singulière")],
    ["page.html", utf16('<a href="simple.txt">suite</a>')],
    ["saine.html", '<a href="simple.txt">suite</a>'],
    ["simple.txt", "Texte ordinaire"],
  ];
  const context = await prepared(t, files);
  const { store, access } = context;
  misread(context, files.slice(0, 3));
  const absent = `sha256/${access.corpus.find("absent.txt").sha256}`;
  const checked = new Set(
    files
      .slice(1, 4)
      .map(([path]) => `sha256/${access.corpus.find(path).sha256}`),
  );
  const start = new Date("2030-07-01T10:00:00Z");
  const restored = new Date("2030-07-08T10:00:00Z");
  const { get } = access.blobs;
  let attempts = 0;
  access.blobs.get = (name, ...rest) => {
    if (name === absent) return null;
    if (checked.has(name) && Date.now() < restored) {
      attempts++;
      throw new Error("Blob provider failure");
    }
    return get(name, ...rest);
  };
  t.mock.method(console, "error", () => {});
  // New documents come first and do not wait for the unreadable ones.
  await access.publish([...files, ["nouveau.txt", "Texte nouveau"]]);
  const upgraded = contentIndex(store, access);
  await upgraded.step(start);
  assert.equal(upgraded.search("nouveau").hits.length, 1);
  await settle(upgraded, start, restored);
  // Soon at first, then once a day.
  assert.equal(attempts, 3 * 14);
  assert.equal(upgraded.status().complete, true);
  assert.equal(upgraded.status().paused, "");
  // Only what is known to be misread counts as incomplete.
  assert.equal(upgraded.status().partial, 2);
  assert.equal(upgraded.search("absent").hits[0].partial, true);
  assert.deepEqual(upgraded.relations("saine.html").coverage.outgoing, []);

  await settle(upgraded, restored);
  assert.equal(upgraded.status().partial, 1);
  assert.equal(upgraded.search("singuliere").hits[0].partial, false);
  assert.deepEqual(
    upgraded
      .relations("simple.txt")
      .incoming.map(({ path }) => path)
      .sort(),
    ["page.html", "saine.html"],
  );
});
for (const paused of ["storage-budget", "original-unavailable", "index-error"])
  test(`an index stopped by ${paused} is corrected and resumes with a publication`, async (t) => {
    const files = Array.from({ length: 70 }, (_, i) => [
      `texte${i}.txt`,
      utf16(`Comparaison ${i}`),
    ]);
    const context = await prepared(t, files);
    const { store, access } = context;
    misread(context, files);
    outdate(store, { paused });
    const upgraded = contentIndex(store, access);
    await settle(upgraded);
    assert.equal(upgraded.status().paused, paused);
    assert.equal(upgraded.search("comparaison").hits.length, 70);
    await access.publish([...files, ["nouveau.txt", "Texte nouveau"]]);
    // One wake-up, as after a publication.
    await upgraded.step();
    assert.equal(upgraded.search("nouveau").hits.length, 1);
    assert.equal(upgraded.next(), null);
  });
test("a failed check of an earlier index keeps its saved progress", async (t) => {
  const files = [["ancien.txt", utf16("Comparaison singulière")]];
  const context = await prepared(t, files);
  const { store, access } = context;
  misread(context, files);
  const upgraded = contentIndex(store, access);
  const { transaction } = store.db;
  store.db.transaction = (run) =>
    transaction(() => {
      run();
      throw new Error("Temporary database failure");
    });
  await upgraded.step();
  store.db.transaction = transaction;
  assert.equal(upgraded.search("singuliere").hits.length, 0);
  await settle(upgraded);
  assert.equal(upgraded.search("singuliere").hits.length, 1);
  // The index was ready before the failure and still follows publications.
  assert.equal(upgraded.status().paused, "");
  await access.publish([...files, ["nouveau.txt", "Texte nouveau"]]);
  await settle(upgraded);
  assert.equal(upgraded.search("nouveau").hits.length, 1);
});

test("a check that keeps failing after a daily pause waits between attempts", async (t) => {
  const files = [["ancien.txt", utf16("Comparaison singulière")]];
  const context = await prepared(t, files);
  const { store, access } = context;
  misread(context, files);
  outdate(store, { paused: "daily-budget", day: "2030-06-30" });
  store.db
    .prepare(
      "CREATE TRIGGER refus BEFORE UPDATE ON reading_content BEGIN SELECT RAISE(ABORT,'full'); END",
    )
    .run();
  const upgraded = contentIndex(store, access);
  const now = new Date("2030-07-01T10:00:00Z");
  t.mock.method(Date, "now", () => now.getTime());
  // The pause of the previous day is over.
  assert.ok(upgraded.next() < now.getTime());
  await upgraded.step(now);
  assert.equal(upgraded.next(), now.getTime() + 60_000);
  assert.equal(upgraded.status().day, "2030-07-01");
});
