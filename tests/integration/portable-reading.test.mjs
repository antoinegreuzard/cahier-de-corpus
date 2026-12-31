import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { privateFileBlobs } from "../../server/portable/node.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import {
  DOCX_PREVIEW_BYTES,
  TEXT_PREVIEW_BYTES,
} from "../../shared/file-preview.ts";
import { denseHtml } from "../helpers/dense-html.mjs";
import { sampleWord } from "../helpers/format-fixtures.mjs";
import { zipEntries } from "../helpers/library-bundle.mjs";

const readerOrigin = "https://cahier.example.test";
const adminToken = "portable-reading-admin-fixture".padEnd(32, "a");
const readerToken = "portable-reading-reader-fixture".padEnd(32, "b");
const folder = "Sources/";
const note = `${folder}récit-2.md`;
const nextNote = `${folder}récit-10.md`;
const atlas = `${folder}atlas.html`;
const report = `${folder}rapport.pdf`;
const zip = `${folder}inventaire.zip`;
const nested = `${folder}50%_été/`;
const anchor = "preuve-é+%26";
const noteText = [
  "# Récit",
  `Été et comparaison. [Atlas](atlas.html#${encodeURIComponent(anchor)}) [Absent](absent.txt) [Référence](https://example.test)`,
  "[Dossier](./) [Racine](../) [Autre casse](../sources/) [Préfixe incomplet](../Source/)",
  "[Dossier exact](50%25_%C3%A9t%C3%A9/) [Caractère distinct](50%25_%C3%A9t_/)",
].join("\n");
const atlasText = `<main><h1 id="${anchor}">Atlas fictif</h1><img src="image.png"><a href="récit-2.md#récit">Récit</a><iframe src="https://example.test"></iframe></main>`;
const archiveText =
  '<main><h1 id="photo">Carte dans le lot</h1><img src="image.png"><a href="#photo">Photo</a></main>';
const image = Buffer.from([137, 80, 78, 71]);
const pdf = "%PDF-1.6\nRapport fictif";
const largeText = `${"a".repeat(TEXT_PREVIEW_BYTES)}b`;
const zipFiles = (entries) =>
  zipEntries(
    entries.map(([name, value]) => [
      name,
      Buffer.from(value).toString("base64"),
    ]),
  );

test("the portable reader protects and navigates versioned originals, archives and publications", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-reading-"));
  const db = openLocalSqlite(join(root, "runtime.sqlite"));
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  const records = new Map(
    [
      [note, noteText],
      [
        nextNote,
        `[Récit](#/corpus?${new URLSearchParams({ path: note, fragment: "récit" })})`,
      ],
      [atlas, atlasText],
      [report, pdf],
      [`${nested}feuille.bin`, "Pièce d’un dossier archivé"],
      [`${folder}image.png`, image],
      [`${folder}rapport.docx`, sampleWord],
      [`${folder}long.docx`, Buffer.alloc(DOCX_PREVIEW_BYTES + 1)],
      [`${folder}texte.txt`, largeText],
      [`${folder}texte-copie.TXT`, largeText],
      [`${folder}texte-octets.bin`, largeText],
      [`${folder}texte-limite.txt`, "c".repeat(256 * 1024)],
      [`${folder}brut.bin`, Buffer.from([0, 1, 2])],
      [
        zip,
        zipFiles([
          ["atlas.html", archiveText],
          ["image.png", image],
          ["preuve.txt", "pièce fictive"],
        ]),
      ],
      [`${folder}invalide.zip`, "Fichier ZIP invalide"],
      ...Array.from({ length: 4 }, (_, n) => [
        `${folder}autre-${n}.zip`,
        zipFiles([[`autre-${n}.txt`, "Archives fictives"]]),
      ]),
      [
        "ancien.md",
        Array.from({ length: 257 }, (_, i) => `[Note ${i}](note-${i}.md)`).join(
          "\n",
        ),
      ],
    ].map(([path, value]) => [
      path,
      { revision: "1", body: Buffer.from(value) },
    ]),
  );
  let now = new Date("2030-07-01T18:12:00Z");
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    adminToken,
    readerToken,
    publicOrigin: readerOrigin,
    clock: () => now,
    source: {
      kind: "google-drive",
      identity: "portable-reading-fixture",
      async inventory() {
        return [...records].map(([path, record]) => ({
          id: path,
          path,
          revision: record.revision,
          bytes: record.body.byteLength,
          modifiedAt: record.revision === "2" ? "2030-07-02T10:00:00Z" : null,
          mime: null,
        }));
      },
      async open(entry) {
        return new Response(records.get(entry.id).body).body;
      },
    },
  });
  const get = (path, headers = {}) =>
    runtime.fetch(
      new Request(readerOrigin + path, {
        headers: { authorization: `Bearer ${adminToken}`, ...headers },
      }),
    );
  const file = (path, query = {}, headers) =>
    get(`/api/corpus/file?${new URLSearchParams({ path, ...query })}`, headers);
  const json = async (value) => {
    const response = await value;
    assert.equal(response.status, 200);
    return response.json();
  };
  const sync = async () => {
    const requested = await runtime.fetch(
      new Request(`${readerOrigin}/api/admin/corpus-sync`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          origin: readerOrigin,
        },
      }),
    );
    assert.equal(requested.status, 202);
    for (let step = 0; step < records.size + 10; step++) {
      if (!(await runtime.tick()))
        return (await json(get("/api/corpus"))).snapshot;
    }
    assert.fail("La réception n’a pas atteint un état stable.");
  };

  const empty = await json(get("/api/corpus"));
  assert.equal(empty.snapshot, null);
  assert.equal(empty.total, 0);
  assert.equal((await json(get("/api/search-index"))).complete, false);
  assert.deepEqual((await json(get("/api/document-catalog"))).documents, []);
  assert.deepEqual((await json(get("/api/home-documents"))).documents, []);
  const first = await sync();
  assert.ok(first);

  await t.test(
    "PDF ranges and downloads select only the requested file",
    async (t) => {
      const query = t.mock.method(db, "query");
      const range = await file(
        report,
        { mode: "view", snapshot: first },
        { range: "bytes=0-7" },
      );
      assert.equal(range.status, 206);
      assert.equal(
        range.headers.get("content-range"),
        `bytes 0-7/${pdf.length}`,
      );
      assert.match(range.headers.get("content-disposition"), /^inline/);
      assert.equal(await range.text(), pdf.slice(0, 8));
      const download = await file(report, { mode: "download" });
      assert.equal(download.status, 200);
      assert.match(download.headers.get("content-disposition"), /^attachment/);
      assert.equal(await download.text(), pdf);
      const reads = query.mock.calls
        .map(({ arguments: [sql] }) => sql)
        .filter((sql) => /FROM cahier_entries\b/.test(sql));
      assert.equal(reads.length, 2);
      for (const sql of reads)
        assert.match(sql, /WHERE run_id=\? AND path_hash=\?/);
    },
  );

  await t.test(
    "search coverage counts only distinct truncated indexed text",
    async () => {
      const status = await json(get("/api/search-index"));
      assert.equal(status.indexed, 6);
      assert.equal(status.partial, 1);
      for (const [name, analyzed, partial] of [
        ["texte-copie.TXT", true, true],
        ["texte-limite.txt", true, false],
        ["texte-octets.bin", false, false],
      ]) {
        const related = await json(
          get(
            `/api/corpus/relations?${new URLSearchParams({ path: `${folder}${name}` })}`,
          ),
        );
        assert.equal(related.analyzed, analyzed);
        assert.equal(related.partial, partial);
        assert.equal(related.index.partial, 1);
      }
      const links = await json(get("/api/corpus/relations?path=ancien.md"));
      assert.equal(links.outgoing.length, 256);
      assert.equal(links.partial, true);
      assert.deepEqual(links.coverage.outgoing, ["link-limit"]);
    },
  );

  await t.test(
    "full-text catalogues fetch snippets only for the filtered page",
    async (t) => {
      const query = t.mock.method(db, "query");
      const filters = {
        snapshot: first,
        scope: "content",
        q: "RÉCIT",
        category: "sources",
        format: "md",
        sort: "size",
        offset: "1",
        limit: "1",
      };
      const catalogue = (endpoint, extra) =>
        json(
          get(
            `/api/${endpoint}?${new URLSearchParams({ ...filters, ...extra })}`,
          ),
        );
      const corpus = await catalogue("corpus", { prefix: folder });
      const documents = await catalogue("document-catalog", { folder });
      for (const result of [corpus, documents]) {
        assert.equal(result.total, 2);
        assert.equal(result.index.snapshot, first);
        assert.equal(result.index.partial, 1);
        assert.equal(result.capped, false);
      }
      assert.deepEqual(
        corpus.files.map(({ path }) => path),
        [nextNote],
      );
      assert.deepEqual(
        documents.documents.map(({ path }) => path),
        [nextNote],
      );
      assert.match(corpus.files[0].snippet, /Récit/);
      assert.equal(documents.documents[0].excerpt, corpus.files[0].snippet);

      const longQuery = [
        "récit",
        ...Array.from({ length: 110 }, (_, i) =>
          String.fromCharCode(0x4e00 + i),
        ),
      ].join(" ");
      const noMatches = await catalogue("corpus", {
        q: longQuery,
        offset: "0",
      });
      assert.equal(noMatches.total, 0);
      const bodyReads = query.mock.calls.filter(({ arguments: [sql] }) =>
        /\b(?:s|legacy)\.body\b/.test(sql),
      );
      assert.equal(bodyReads.length, 2);
      for (const {
        arguments: [sql, parameters],
        result,
      } of bodyReads) {
        assert.match(sql, /e\.path_hash IN/);
        assert.equal(parameters.length, 2);
        assert.deepEqual(
          (await result).map(({ path }) => path),
          [nextNote],
        );
      }
      const {
        arguments: [, parameters],
      } = query.mock.calls.findLast(({ arguments: [sql] }) =>
        sql.startsWith("WITH matches"),
      );
      assert.equal(parameters.length, 3);
      assert.equal(parameters[1], 111);
    },
  );

  await t.test(
    "HTML isolation, original downloads and bounded previews",
    async () => {
      const anon = await runtime.fetch(
        new Request(
          `${readerOrigin}/api/corpus/file?path=${encodeURIComponent(atlas)}&mode=html`,
        ),
      );
      assert.equal(anon.status, 401);
      const sameOriginFrame = {
        "sec-fetch-dest": "iframe",
        "sec-fetch-site": "same-origin",
      };
      for (const [path, member] of [
        [atlas, null],
        [zip, "atlas.html"],
      ]) {
        const options = { mode: "html", ...(member ? { member } : {}) };
        const redirected = await file(path, options);
        assert.equal(redirected.status, 303);
        const destination = new URL(
          redirected.headers.get("location"),
          readerOrigin,
        );
        assert.equal(destination.origin, readerOrigin);
        assert.equal(destination.pathname, "/corpus");
        assert.equal(destination.searchParams.get("path"), path);
        assert.equal(destination.searchParams.get("member"), member);
        assert.equal(destination.searchParams.get("snapshot"), first);
        assert.equal(
          redirected.headers.get("cache-control"),
          "private, no-store",
        );
        assert.match(redirected.headers.get("vary"), /Sec-Fetch-Dest/);
        const embedded = await file(path, options, sameOriginFrame);
        assert.equal(embedded.status, 200);
        assert.match(
          embedded.headers.get("content-security-policy"),
          /sandbox allow-scripts/,
        );
        const html = await embedded.text();
        assert.match(html, /data:image\/png;base64/);
        assert.doesNotMatch(html, /<iframe/);
        if (member) assert.match(html, /href="#photo"/);
        else assert.match(html, /data-cahier-path="Sources\/récit-2.md"/);
      }
      const download = await file(atlas, { mode: "download" });
      assert.match(download.headers.get("content-disposition"), /^attachment/);
      assert.match(
        download.headers.get("content-security-policy"),
        /default-src 'none'/,
      );
      assert.equal(await download.text(), atlasText);
      const img = await file(`${folder}image.png`, { mode: "view" });
      assert.match(img.headers.get("content-disposition"), /^inline/);
      assert.deepEqual(Buffer.from(await img.arrayBuffer()), image);
      const head = await runtime.fetch(
        new Request(
          `${readerOrigin}/api/corpus/file?${new URLSearchParams({ path: atlas, mode: "download" })}`,
          {
            method: "HEAD",
            headers: { authorization: `Bearer ${adminToken}` },
          },
        ),
      );
      assert.equal(
        Number(head.headers.get("content-length")),
        Buffer.byteLength(atlasText),
      );
      assert.equal(await head.text(), "");

      const text = await json(file(`${folder}texte.txt`, { mode: "preview" }));
      assert.equal(text.truncated, true);
      assert.equal(text.body.length, TEXT_PREVIEW_BYTES);
      const word = await json(
        file(`${folder}rapport.docx`, { mode: "preview" }),
      );
      assert.equal(word.kind, "docx");
      assert.match(JSON.stringify(word.blocks), /Rapport de comparaison/);
      const oversized = await json(
        file(`${folder}long.docx`, { mode: "preview" }),
      );
      assert.equal(oversized.kind, "unavailable");
      const unsupported = await file(`${folder}brut.bin`, { mode: "preview" });
      assert.equal((await unsupported.json()).error, "NO_FILE_PREVIEW");
      const notHtml = await file(note, { mode: "html" }, sameOriginFrame);
      assert.equal((await notHtml.json()).error, "NOT_HTML");
    },
  );

  await t.test(
    "archive members retain provenance, ranges and directory lookup",
    async () => {
      const listing = await json(file(zip, { mode: "members" }));
      assert.deepEqual(listing.members.map(({ path }) => path).sort(), [
        "atlas.html",
        "image.png",
        "preuve.txt",
      ]);
      const info = await json(file(zip, { member: "preuve.txt" }));
      assert.equal(info.archivePath, zip);
      assert.equal(info.path, "preuve.txt");
      assert.deepEqual(info.history, []);
      assert.equal(info.neighbors.previous, "image.png");
      const body = await json(
        file(zip, { mode: "text", member: "preuve.txt" }),
      );
      assert.equal(body.body, "pièce fictive");
      const span = await file(
        zip,
        { mode: "download", member: "preuve.txt" },
        { range: "bytes=-7" },
      );
      assert.equal(span.status, 206);
      assert.equal(await span.text(), "fictive");
      const outside = await file(
        zip,
        { mode: "download", member: "preuve.txt" },
        { range: "bytes=55-70" },
      );
      assert.equal(outside.status, 416);
      assert.equal(
        outside.headers.get("content-range"),
        `bytes */${Buffer.byteLength(body.body)}`,
      );
      assert.equal((await file(zip, { member: "absent.txt" })).status, 404);
      assert.equal(
        (await (await file(note, { mode: "members" })).json()).error,
        "NOT_ARCHIVE",
      );

      const locate = (offset) =>
        json(
          get(
            `/api/corpus/locate?${new URLSearchParams({ path: `${folder}preuve.txt`, offset })}`,
          ),
        );
      const page = await locate(0);
      assert.equal(page.nextOffset, 5);
      const remaining = await locate(page.nextOffset);
      assert.equal(remaining.nextOffset, null);
      assert.deepEqual(
        [...page.matches, ...remaining.matches],
        [{ archivePath: zip, member: "preuve.txt" }],
      );
      assert.equal(page.unreadable + remaining.unreadable, 1);
    },
  );

  await t.test(
    "search filters, references and journal pagination use published snapshots",
    async () => {
      const rootList = await json(get("/api/corpus"));
      assert.deepEqual(rootList.folders, [folder]);
      assert.deepEqual(
        rootList.files.map(({ path }) => path),
        ["ancien.md"],
      );
      const firstPage = await json(
        get(
          `/api/corpus?${new URLSearchParams({ prefix: folder, format: "md", sort: "size", offset: "1", limit: "1" })}`,
        ),
      );
      assert.equal(firstPage.total, 2);
      assert.equal(firstPage.files[0].path, nextNote);
      const named = await json(
        get(
          "/api/document-catalog?folder=Sources%2F&format=md&sort=recent&q=RECIT",
        ),
      );
      assert.deepEqual(
        named.documents.map(({ path }) => path),
        [note, nextNote],
      );
      const titleQuery = new URLSearchParams({ q: named.documents[0].title });
      const byTitle = await json(get(`/api/document-catalog?${titleQuery}`));
      assert.deepEqual(
        byTitle.documents.map(({ path }) => path),
        [note],
      );
      assert.equal((await json(get(`/api/corpus?${titleQuery}`))).total, 0);
      const hit = await json(
        get("/api/corpus?scope=content&q=ete+comparaison"),
      );
      assert.equal(hit.files[0].path, note);
      assert.match(hit.files[0].snippet, /Été/);
      assert.equal(hit.index.snapshot, first);
      assert.equal(
        (await json(get("/api/corpus?scope=content&q=..."))).total,
        0,
      );
      assert.equal(
        (await (await get("/api/corpus?offset=-1")).json()).error,
        "INVALID_PAGINATION",
      );
      const related = await json(
        get(`/api/corpus/relations?${new URLSearchParams({ path: note })}`),
      );
      assert.equal(related.analyzed, true);
      assert.equal(
        related.outgoing.find(({ path }) => path === atlas).fragment,
        anchor,
      );
      assert.equal(
        related.outgoing.find(({ path }) => path.endsWith("absent.txt")).state,
        "missing",
      );
      for (const [path, state] of [
        ["", "available"],
        [folder, "available"],
        [nested, "available"],
        ["sources/", "missing"],
        ["Source/", "missing"],
        [`${folder}50%_ét_/`, "missing"],
      ])
        assert.equal(
          related.outgoing.find((target) => target.path === path).state,
          state,
          path,
        );
      assert.deepEqual(
        related.incoming.map(({ path }) => path).sort(),
        [atlas, nextNote].sort(),
      );
      const legacy = await json(
        get(`/api/corpus/relations?${new URLSearchParams({ path: nextNote })}`),
      );
      assert.deepEqual(
        legacy.outgoing.map(({ path, fragment, state }) => ({
          path,
          fragment,
          state,
        })),
        [{ path: note, fragment: "récit", state: "available" }],
      );
      const binary = await json(
        get(
          `/api/corpus/relations?${new URLSearchParams({ path: `${folder}brut.bin` })}`,
        ),
      );
      assert.equal(binary.analyzed, false);
      const partial = await json(
        get(
          `/api/corpus/relations?${new URLSearchParams({ path: `${folder}texte.txt` })}`,
        ),
      );
      assert.equal(partial.partial, true);

      now = new Date("2030-07-02T18:12:00Z");
      const previousDocument = {
        path: "ancien.md",
        snapshot: first,
        fragment: anchor,
      };
      const previousMember = {
        path: zip,
        snapshot: first,
        member: "preuve.txt",
        fragment: anchor,
      };
      const previousFolder = { path: nested, snapshot: first };
      records.set(note, {
        revision: "2",
        body: Buffer.from(
          [
            "# Nouvelle version",
            `[Note](/corpus?${new URLSearchParams(previousDocument)})`,
            `[Archive](/#/corpus?${new URLSearchParams(previousMember)})`,
            `[Ancien dossier](/corpus?${new URLSearchParams(previousFolder)})`,
            "[Dossier supprimé](50%25_%C3%A9t%C3%A9/)",
            "[Indisponible](/corpus?path=missing.md&snapshot=inexistant)",
          ].join("\n"),
        ),
      });
      records.delete("ancien.md");
      records.delete(`${nested}feuille.bin`);
      records.set("nouveau.md", {
        revision: "1",
        body: Buffer.from("Nouvelle note"),
      });
      const second = await sync();
      assert.notEqual(second, first);
      assert.deepEqual(
        (await json(file(note))).history.map(({ version }) => version),
        [2, 1],
      );
      assert.deepEqual(
        (await json(file(nextNote))).history.map(({ version }) => version),
        [1],
      );
      assert.equal(
        (await json(file(note, { mode: "text", snapshot: first }))).body,
        noteText,
      );
      const historicalRelations = await json(
        get(
          `/api/corpus/relations?${new URLSearchParams({ path: note, snapshot: first })}`,
        ),
      );
      const atlasLink = historicalRelations.outgoing.find(
        ({ path }) => path === atlas,
      );
      const destination = new URL(atlasLink.href, readerOrigin);
      assert.equal(destination.pathname, "/corpus");
      assert.deepEqual(Object.fromEntries(destination.searchParams), {
        path: atlas,
        snapshot: first,
        fragment: anchor,
      });
      const currentRelations = await json(
        get(`/api/corpus/relations?${new URLSearchParams({ path: note })}`),
      );
      for (const target of [previousDocument, previousMember, previousFolder]) {
        const link = currentRelations.outgoing.find(
          ({ path, snapshot }) =>
            path === target.path && snapshot === target.snapshot,
        );
        assert.equal(link.state, "available");
        assert.deepEqual(
          Object.fromEntries(new URL(link.href, readerOrigin).searchParams),
          target,
        );
      }
      const currentFolder = currentRelations.outgoing.find(
        ({ path, snapshot }) => path === nested && !snapshot,
      );
      assert.equal(currentFolder.state, "missing");
      assert.equal(
        new URL(currentFolder.href, readerOrigin).searchParams.get("snapshot"),
        second,
      );
      assert.equal(
        currentRelations.outgoing.find(({ path }) => path === "missing.md")
          .state,
        "missing",
      );
      const currentArchiveRelations = await json(
        get(`/api/corpus/relations?${new URLSearchParams({ path: zip })}`),
      );
      assert.deepEqual(currentArchiveRelations.incoming, []);
      assert.equal(currentArchiveRelations.incomingPartial, true);
      assert.deepEqual(currentArchiveRelations.coverage.incoming, [
        "corpus-partial",
      ]);
      const journal = await json(get("/api/publication-catalog"));
      assert.deepEqual(
        journal.items.map(({ id }) => id),
        [second, first],
      );
      assert.deepEqual(
        journal.items.map(({ added, updated, removed }) => [
          added,
          updated,
          removed,
        ])[0],
        [1, 1, 2],
      );
      assert.deepEqual(
        (await json(get("/api/publication-catalog?offset=1"))).items.map(
          ({ id }) => id,
        ),
        [first],
      );
      const details = await json(
        get(`/api/publication-catalog/${second}?offset=1`),
      );
      assert.equal(details.total, 4);
      assert.equal(details.items.length, 3);
      assert.equal(
        details.items
          .find(({ kind }) => kind === "removed")
          .href.includes(first),
        true,
      );
      const onlyFirst = await json(
        get(`/api/publication-catalog?publication=${first}`),
      );
      assert.deepEqual(
        onlyFirst.items.map(({ id }) => id),
        [first],
      );
    },
  );

  now = new Date("2030-07-03T18:12:00Z");
  records.delete(`${folder}texte.txt`);
  records.delete(`${folder}texte-copie.TXT`);
  records.set(atlas, {
    revision: "2",
    body: Buffer.from(`${atlasText}\n<!-- édition révisée -->`),
  });
  records.set("nouveau.md", {
    revision: "2",
    body: Buffer.from(
      [
        ...Array.from({ length: 256 }, (_, i) => `[Note ${i}](note-${i}.md)`),
        `[Archive](${encodeURI(zip)})`,
      ].join("\n"),
    ),
  });
  await sync();
  const updatedStatus = await json(get("/api/search-index"));
  assert.equal(updatedStatus.indexed, 5);
  assert.equal(updatedStatus.partial, 0);
  const archiveRelations = await json(
    get(`/api/corpus/relations?${new URLSearchParams({ path: zip })}`),
  );
  assert.deepEqual(archiveRelations.incoming, []);
  assert.equal(archiveRelations.incomingPartial, true);
  assert.deepEqual(archiveRelations.coverage.incoming, ["corpus-partial"]);
  const cappedSource = await json(get("/api/corpus/relations?path=nouveau.md"));
  assert.deepEqual(cappedSource.coverage.outgoing, ["link-limit"]);
  assert.deepEqual(cappedSource.coverage.incoming, []);
  assert.equal(cappedSource.incomingPartial, false);
  const historical = await json(
    get(
      `/api/corpus?${new URLSearchParams({ snapshot: first, scope: "content", q: "été" })}`,
    ),
  );
  assert.equal(historical.index.partial, 1);

  const { changes } = await db.execute(
    `DELETE FROM cahier_corpus_objects WHERE storage_key IN (
      SELECT storage_key FROM cahier_entries WHERE run_id=? AND path IN (?,?)
    )`,
    [first, "ancien.md", atlas],
  );
  assert.equal(changes, 2);
  const links = await json(
    get(`/api/corpus/relations?${new URLSearchParams({ path: note })}`),
  );
  assert.equal(
    links.outgoing.find(({ path }) => path === "ancien.md").state,
    "pruned",
  );
  const sameSnapshot = await json(
    get(
      `/api/corpus/relations?${new URLSearchParams({ path: note, snapshot: first })}`,
    ),
  );
  assert.equal(
    sameSnapshot.outgoing.find(({ path }) => path === atlas).state,
    "pruned",
  );

  await t.test(
    "full-text catalogues cap matches before pagination",
    async () => {
      // Copies of one indexed original exercise the cap without ingesting gigabytes.
      await db.execute(
        `WITH RECURSIVE copies(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM copies WHERE n<2000)
       INSERT INTO cahier_entries
         (run_id,file_id,path_hash,path,metadata,fingerprint,version_no,content_hash,storage_key,byte_count)
       SELECT e.run_id,'copy-'||n,'copy-'||n,'copies/'||n||'.md',e.metadata,
              e.fingerprint,e.version_no,e.content_hash,e.storage_key,e.byte_count
       FROM copies CROSS JOIN cahier_entries e WHERE e.run_id=? AND e.path=?`,
        [first, note],
      );
      const search = new URLSearchParams({
        snapshot: first,
        scope: "content",
        q: "comparaison",
        offset: "2000",
      });
      const result = await json(get(`/api/corpus?${search}`));
      assert.equal(result.capped, true);
      assert.equal(result.total, 2000);
      assert.deepEqual(result.files, []);
    },
  );
});

test("the portable reader publishes complex notes and indexes a previewed archive once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-bounds-"));
  const db = openLocalSqlite(join(root, "runtime.sqlite"));
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  const diagnostics = t.mock.method(console, "error", () => {});
  const records = new Map([
    ["dense.md", Buffer.from(">".repeat(20_000) + " marqueur")],
    ["dense.html", Buffer.from(denseHtml + " marqueur")],
    [
      "lot.zip",
      zipFiles([
        [
          "atlas.html",
          Array.from({ length: 30 }, (_, i) => `<img src="${i % 3}.png">`).join(
            "",
          ),
        ],
        ...[0, 1, 2].map((i) => [`${i}.png`, image]),
      ]),
    ],
  ]);
  const blobs = privateFileBlobs(join(root, "blobs"));
  const runtime = await createPortableRuntime({
    db,
    blobs,
    adminToken,
    readerToken,
    publicOrigin: readerOrigin,
    clock: () => new Date("2030-07-01T18:12:00Z"),
    source: {
      kind: "google-drive",
      identity: "portable-bounds-fixture",
      inventory: async () =>
        [...records].map(([path, body]) => ({
          id: path,
          path,
          revision: "1",
          bytes: body.byteLength,
          modifiedAt: null,
          mime: null,
        })),
      open: async (entry) => new Response(records.get(entry.id)).body,
    },
  });
  const request = (path, options = {}) =>
    runtime.fetch(
      new Request(readerOrigin + path, {
        ...options,
        headers: {
          authorization: `Bearer ${adminToken}`,
          origin: readerOrigin,
          ...options.headers,
        },
      }),
    );
  assert.equal(
    (await request("/api/admin/corpus-sync", { method: "POST" })).status,
    202,
  );
  for (let step = 0; step < 20 && (await runtime.tick()); step++);
  const found = await (
    await request("/api/corpus?scope=content&q=marqueur")
  ).json();
  assert.deepEqual(
    found.files.map(({ path }) => path),
    ["dense.html", "dense.md"],
  );
  assert.ok(
    diagnostics.mock.calls.some(
      ({ arguments: [message] }) =>
        message === "READING_INDEX_LINK_EXTRACTION_FAILED",
    ),
  );
  assert.equal(
    diagnostics.mock.calls.filter(
      ({ arguments: [message] }) =>
        message === "READING_INDEX_LINK_EXTRACTION_FAILED",
    ).length,
    1,
  );
  // The original stays available when the preview is refused.
  const refused = await request("/api/corpus/file?path=dense.html&mode=html", {
    headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" },
  });
  assert.equal(refused.status, 413);
  assert.deepEqual(await refused.json(), {
    error: "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
  });
  const original = await request(
    "/api/corpus/file?path=dense.html&mode=download",
  );
  assert.equal(await original.text(), denseHtml + " marqueur");
  const open = t.mock.method(blobs, "open");
  const preview = await request(
    "/api/corpus/file?path=lot.zip&member=atlas.html&mode=html",
    {
      headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" },
    },
  );
  assert.equal(preview.status, 200);
  assert.equal(
    (await preview.text()).match(/data:image\/png;base64/g).length,
    30,
  );
  // One read for the page itself, one shared by all of its resources.
  assert.equal(open.mock.callCount(), 2);
});

test("portable references resolve whatever the form of their accents", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-accents-"));
  const db = openLocalSqlite();
  t.after(async () => {
    await db.close();
    await rm(root, { force: true, recursive: true });
  });
  const forms = ["NFC", "NFD"];
  const target = "Séries/relevé.md";
  const records = new Map([
    [
      "é.md".normalize("NFD"),
      forms
        .flatMap((form) => [
          `[pièce](${target.normalize(form)})`,
          `[route](/corpus?path=${encodeURIComponent(target.normalize(form))})`,
          `[dossier](${"Séries/".normalize(form)})`,
        ])
        .join(" "),
    ],
    [target.normalize("NFD"), "[retour](../é.md)".normalize("NFD")],
  ]);
  const runtime = await createPortableRuntime({
    db,
    blobs: privateFileBlobs(join(root, "blobs")),
    adminToken,
    readerToken,
    publicOrigin: readerOrigin,
    clock: () => new Date("2030-07-01T18:12:00Z"),
    source: {
      kind: "directory",
      identity: "portable-accents-fixture",
      async inventory() {
        return [...records].map(([path, body]) => ({
          id: path,
          path,
          revision: "1",
          bytes: Buffer.byteLength(body),
          modifiedAt: null,
          mime: null,
        }));
      },
      async open(entry) {
        return new Response(records.get(entry.id)).body;
      },
    },
  });
  await runtime.fetch(
    new Request(`${readerOrigin}/api/admin/corpus-sync`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}`, origin: readerOrigin },
    }),
  );
  for (let step = 0; step < 20 && (await runtime.tick()); step++);
  for (const form of forms) {
    const relations = async (path) => {
      const response = await runtime.fetch(
        new Request(
          `${readerOrigin}/api/corpus/relations?${new URLSearchParams({ path: path.normalize(form) })}`,
          { headers: { authorization: `Bearer ${adminToken}` } },
        ),
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const { outgoing, incoming: back } = await relations("é.md");
    assert.deepEqual(
      back.map(({ path }) => path),
      [target],
    );
    assert.deepEqual(
      outgoing.map(({ path, state }) => [path.normalize("NFC"), state]).sort(),
      forms
        .flatMap(() => [
          ["Séries/", "available"],
          [target, "available"],
          [target, "available"],
        ])
        .sort(),
    );
    const { incoming } = await relations(target);
    assert.deepEqual(
      incoming.map(({ path }) => path),
      ["é.md"],
    );
  }
});
