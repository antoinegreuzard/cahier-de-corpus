import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { createPortableNotes } from "../../server/portable/notes.ts";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../../shared/branding.ts";

const engines = [
  { engine: "SQLite", open: () => openLocalSqlite() },
  {
    engine: "PostgreSQL",
    driver: "postgres",
    url: process.env.CAHIER_TEST_POSTGRES_NOTES_URL,
  },
  {
    engine: "MariaDB",
    driver: "mariadb",
    url: process.env.CAHIER_TEST_MARIADB_NOTES_URL,
  },
  {
    engine: "libSQL",
    driver: "libsql",
    url: process.env.CAHIER_TEST_LIBSQL_URL,
    authToken: process.env.CAHIER_TEST_LIBSQL_AUTH_TOKEN || "local-test-token",
  },
];

for (const { engine, driver, open, url, authToken } of engines)
  test(
    `${engine} notes preserve draft privacy, history, downloads and atomic imports`,
    {
      skip:
        !open && !url
          ? "Address of the isolated notes test database is not configured"
          : false,
    },
    async (t) => {
      const connection = open
        ? open()
        : openPortableDatabase({ driver, url, authToken });
      const suffix = randomBytes(8).toString("hex");
      const table = (name) => `${name}_${suffix}`;
      const scope = (sql) =>
        sql.replace(
          /\bcahier_note(?:s|_versions|_publications|_state|_search)\b/g,
          table,
        );
      const statements = (executor) => ({
        execute: (sql, args) => executor.execute(scope(sql), args),
        query: (sql, args) => executor.query(scope(sql), args),
      });
      const database = {
        ...statements(connection),
        dialect: connection.dialect,
        transaction: (run) =>
          connection.transaction((tx) => run(statements(tx))),
      };
      t.after(async () => {
        try {
          for (const name of [
            "cahier_note_search",
            "cahier_note_versions",
            "cahier_note_publications",
            "cahier_notes",
            "cahier_note_state",
          ])
            await connection.execute(`DROP TABLE IF EXISTS ${table(name)}`);
        } finally {
          await connection.close();
        }
      });
      const originals = new Map();
      let opened = 0;
      let originalsAvailable = true;
      const blobs = {
        async write(key, body, size) {
          const bytes = await new Response(body).bytes();
          assert.equal(bytes.length, size);
          originals.set(key, bytes);
        },
        async open(key) {
          opened++;
          if (!originalsAvailable) return null;
          const bytes = originals.get(key);
          return bytes
            ? new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes.subarray(0, 2));
                  controller.enqueue(bytes.subarray(2, 4));
                  controller.enqueue(bytes.subarray(4));
                  controller.close();
                },
              })
            : null;
        },
        async remove(key) {
          originals.delete(key);
        },
      };
      const notes = createPortableNotes(database, blobs);
      await notes.initialize();
      const now = new Date("2026-12-15T20:00:00Z");
      const first = {
        sourceKey: "dossier/extrait.md",
        category: "travaux",
        sourceRevision: "A",
        origin: LEGACY_LIBRARY_IMPORT_ORIGIN,
        content: "# Résumé\nUne étoile 🌿.",
      };
      const second = {
        ...first,
        sourceRevision: "a",
        origin: FILE_IMPORT_ORIGIN,
        content: "# Suite\nVersion en cours.",
      };
      const conflict = {
        ...first,
        origin: FILE_IMPORT_ORIGIN,
        content: "# Révision contradictoire",
      };
      const other = { sourceKey: "autre.txt", content: "Annulé" };

      assert.deepEqual(await notes.import([first], now), {
        added: 1,
        updated: 0,
        unchanged: 0,
      });
      const [draft] = await notes.list({ pending: true });
      assert.equal(draft.title, "Résumé");
      assert.equal(draft.version, 1);
      assert.equal(draft.excerpt, "Une étoile 🌿.");
      assert.equal(Object.hasOwn(draft, "storage_key"), false);
      assert.equal(Object.hasOwn(draft, "source_revision_hash"), false);
      assert.deepEqual(await notes.list(), []);
      assert.deepEqual(await notes.list({ q: "etoile" }), []);
      assert.deepEqual(await notes.list({ q: "etoile", pending: true }), [
        draft,
      ]);
      assert.equal(opened, 0);
      assert.equal(await notes.document(draft.id), null);
      assert.equal(await notes.download(draft.id, 1), null);
      assert.deepEqual(
        await notes.import([{ ...first, origin: FILE_IMPORT_ORIGIN }], now),
        { added: 0, updated: 0, unchanged: 1 },
      );
      const replay = {
        ...first,
        origin: FILE_IMPORT_ORIGIN,
        sourceRevision: null,
      };
      assert.deepEqual(await notes.import([replay], now), {
        added: 0,
        updated: 0,
        unchanged: 1,
      });
      assert.equal(originals.size, 1);
      await assert.rejects(
        notes.import([other, conflict], now),
        /version source.*contenu différent/,
      );
      assert.deepEqual(await notes.stats(), {
        documents: 0,
        revisions: 1,
        pending: 1,
      });
      assert.equal(await notes.pendingCount(), 1);
      assert.equal(originals.size, 1);

      const initialRelease = await notes.publish(now);
      assert.equal(initialRelease.count, 1);
      assert.equal(
        (await notes.list({ q: "etoile", category: "travaux" }))[0].id,
        draft.id,
      );
      assert.deepEqual(
        await notes.list({ q: "etoile", category: "sources" }),
        [],
      );
      assert.deepEqual(
        await notes.list({ q: "SUme TOI", folder: "dossier/", format: "md" }),
        await notes.list(),
      );
      assert.equal(opened, 0);

      // Simulate an existing revision that predates the durable index.
      await database.execute(
        "DELETE FROM cahier_note_search WHERE revision_id=?",
        [draft.revision_id],
      );
      assert.deepEqual(await notes.list({ q: "etoile", format: "txt" }), []);
      assert.equal((await notes.list({ q: "resume" }))[0].id, draft.id);
      assert.equal(opened, 0);
      originalsAvailable = false;
      assert.deepEqual(await notes.list({ q: "etoile" }), []);
      assert.equal(opened, 1);
      originalsAvailable = true;
      const [legacy, concurrent] = await Promise.all([
        notes.list({ q: "etoile" }),
        notes.list({ q: "etoile" }),
      ]);
      assert.deepEqual(legacy, concurrent);
      assert.equal(legacy[0].id, draft.id);
      assert.equal(opened, 2);
      const restarted = createPortableNotes(database, blobs);
      await restarted.initialize();
      assert.equal((await restarted.list({ q: "etoile" }))[0].id, draft.id);
      assert.equal(opened, 2);
      assert.deepEqual(await notes.import([second], now), {
        added: 0,
        updated: 1,
        unchanged: 0,
      });
      assert.equal((await notes.import([replay], now, true)).unchanged, 1);
      assert.equal(
        (
          await notes.import(
            [{ ...second, origin: LEGACY_LIBRARY_IMPORT_ORIGIN }],
            now,
          )
        ).unchanged,
        1,
      );
      assert.equal((await notes.document(draft.id)).version, 1);
      const beforeMetadata = opened;
      const metadata = await notes.document(draft.id, 1, true);
      assert.equal(metadata.body, "");
      assert.equal(metadata.title, "Résumé");
      assert.equal(opened, beforeMetadata);
      assert.equal(await notes.download(draft.id, 2), null);
      assert.equal(
        await new Response((await notes.download(draft.id, 1)).body).text(),
        first.content,
      );
      const dailyRelease = await notes.publish(now, "daily");
      assert.equal(dailyRelease.count, 1);
      assert.equal(await notes.publish(now, "daily"), null);
      assert.deepEqual(
        (await notes.document(draft.id)).versions.map(({ version }) => version),
        [2, 1],
      );
      assert.equal((await notes.document(draft.id, 1)).body, first.content);
      assert.deepEqual(
        (await notes.publications()).map(({ added, updated, preview }) => ({
          added,
          updated,
          preview,
        })),
        [
          { added: 0, updated: 1, preview: ["Suite"] },
          { added: 1, updated: 0, preview: ["Résumé"] },
        ],
      );
      assert.deepEqual(await notes.publicationDetails(initialRelease.id), {
        total: 1,
        items: [
          {
            id: draft.id,
            title: "Résumé",
            path: "",
            kind: "added",
            version: 1,
            previousVersion: null,
            href: `/documents/${draft.id}?version=1`,
          },
        ],
      });
      assert.equal(
        (await notes.publicationDetails(dailyRelease.id)).items[0]
          .previousVersion,
        1,
      );
      assert.equal(
        (await notes.publicationDetails(dailyRelease.id, 1)).items.length,
        0,
      );
      await assert.rejects(
        notes.publicationDetails("unknown"),
        /PUBLICATION_NOT_FOUND/,
      );
      await notes.import(
        [
          {
            ...second,
            sourceRevision: "unpublished",
            content: "# Private draft",
          },
        ],
        now,
      );
      const response = await notes.export(now);
      assert.match(response.headers.get("content-disposition"), /attachment/);
      const exported = await response.json();
      assert.equal(exported.schemaVersion, 1);
      assert.equal(exported.documents.length, 2);
      assert.deepEqual(
        exported.documents.map(({ origin }) => origin),
        [LEGACY_LIBRARY_IMPORT_ORIGIN, FILE_IMPORT_ORIGIN],
      );
      assert.deepEqual(
        exported.documents.map(({ dataBase64 }) =>
          Buffer.from(dataBase64, "base64").toString(),
        ),
        [first.content, second.content],
      );
      assert.equal(exported.publications[0].changes[0].from_version, 2);

      const needle = "éclat\0%_😺";
      const prefix = "a".repeat(128 * 1024 - "Index ".length - 3) + needle;
      const tail = " suffixe";
      const content =
        prefix +
        "z".repeat(10 * 1024 * 1024 - Buffer.byteLength(prefix + tail)) +
        tail;
      await notes.import(
        [{ sourceKey: "grand.txt", title: "Index", content }],
        now,
      );
      const before = opened;
      assert.deepEqual(await notes.list({ q: needle }), []);
      const [largeDraft] = await notes.list({
        pending: true,
        q: `ÉCLAT\0%_😺 suffixe`,
      });
      assert.equal(largeDraft.source_key, "grand.txt");
      assert.equal(largeDraft.bytes, 10 * 1024 * 1024);
      assert.deepEqual(
        await notes.list({ pending: true, q: `${needle} absent` }),
        [],
      );
      assert.equal(opened, before);
    },
  );

test(
  "cancelling an export releases a stalled original stream",
  { timeout: 2000 },
  async (t) => {
    const database = openLocalSqlite();
    t.after(() => database.close());
    let cancelled = false;
    const notes = createPortableNotes(database, {
      async write(_key, body) {
        await new Response(body).arrayBuffer();
      },
      async open() {
        return new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("abcdef"));
          },
          cancel() {
            cancelled = true;
          },
        });
      },
      async remove() {},
    });
    await notes.initialize();
    const date = new Date("2026-12-15T20:00:00Z");
    await notes.import([{ sourceKey: "archive.txt", content: "abcdef" }], date);
    await notes.publish(date);
    const reader = (await notes.export(date)).body.getReader();
    const decoder = new TextDecoder();
    assert.match(decoder.decode((await reader.read()).value), /schemaVersion/);
    assert.match(decoder.decode((await reader.read()).value), /dataBase64/);
    assert.equal(decoder.decode((await reader.read()).value), "YWJjZGVm");
    const blockedRead = reader.read();
    await new Promise(setImmediate);
    await reader.cancel();
    assert.equal((await blockedRead).done, true);
    assert.equal(cancelled, true);
  },
);
