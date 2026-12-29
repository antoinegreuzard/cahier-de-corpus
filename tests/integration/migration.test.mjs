import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../../server/store.ts";
test("legacy inline documents remain readable after the chunked-storage migration", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cahier-legacy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "legacy.sqlite");
  let s = openStore(path);
  s.import([
    {
      sourceKey: "legacy.md",
      filename: "legacy.md",
      content: "# Ancien document\nConserver exactement.",
    },
  ]);
  s.publish();
  const id = s.list()[0].id;
  const doc = s.document(id);
  const bytes = s.download(id, 1).blob;
  s.db
    .prepare("UPDATE revisions SET body=?,blob=? WHERE document_id=?")
    .run(doc.body, bytes, id);
  s.db.exec(
    "DELETE FROM revision_chunks; DROP INDEX revisions_source_id; ALTER TABLE revisions DROP COLUMN source_revision;",
  );
  s.close();
  s = openStore(path);
  try {
    assert.equal(s.document(id).body, doc.body);
    assert.deepEqual(s.download(id, 1).blob, bytes);
    assert.equal(s.list({ q: "exactement" }).length, 1);
    assert.equal(s.list({ q: " " }).length, s.list().length);
    assert.deepEqual(s.list({ q: "\u0301" }), []);
  } finally {
    s.close();
  }
});
test("a conflict late in an import transaction rolls back earlier inserted documents and chunks", (t) => {
  const s = openStore();
  t.after(() => s.close());
  s.import([
    { sourceKey: "original.md", content: "original", sourceRevision: "v1" },
  ]);
  assert.throws(
    () =>
      s.import([
        { sourceKey: "new.md", content: "new" },
        { sourceKey: "original.md", content: "changed", sourceRevision: "v1" },
      ]),
    /contenu différent/,
  );
  assert.equal(s.list({ pending: true }).length, 1);
  assert.equal(
    s.db.prepare("SELECT count(*) n FROM revision_chunks").get().n,
    1,
  );
});
test("UTF-8 text spanning chunk boundaries remains intact and searchable", (t) => {
  const s = openStore();
  t.after(() => s.close());
  const content = "é📝".repeat(200000) + "\nRaccord indécidable.";
  s.import([{ sourceKey: "long.md", content }]);
  s.publish();
  const row = s.list({ q: "indecidable" })[0];
  assert.ok(row);
  assert.equal(s.document(row.id).body, content);
  assert.equal(s.download(row.id, 1).blob.toString(), content);
});
