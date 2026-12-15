import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openStore } from "../server/store.ts";
import { dueDate, nextPublication, tick } from "../server/schedule.ts";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../shared/branding.ts";

const record = (content = "# Contrôle\nObservation à vérifier.") => ({
  sourceKey: "suivi.md",
  filename: "suivi.md",
  content,
  category: "travaux",
});
const memory = (t) => {
  const store = openStore();
  t.after(() => store.close());
  return store;
};

test("explicit source revisions preserve repeated content and refuse conflicting versions", (t) => {
  const s = memory(t);
  const records = [
    { ...record("Ancien texte"), sourceRevision: "archive-v1" },
    { ...record("Texte modifié"), sourceRevision: "archive-v2" },
    { ...record("Ancien texte"), sourceRevision: "archive-v3" },
  ];
  s.import(records, new Date(), { historical: true });
  assert.equal(s.list({ pending: true })[0].version, 3);
  assert.deepEqual(s.import(records, new Date(), { historical: true }), {
    added: 0,
    updated: 0,
    unchanged: 3,
  });
  assert.throws(
    () => s.import([{ ...record("Altéré"), sourceRevision: "archive-v1" }]),
    /contenu différent/,
  );
  assert.equal(s.pendingCount(), 3);
});

test("historical re-import skips known originals while normal imports preserve intentional reversions", (t) => {
  const s = memory(t);
  s.import(
    [record("Version ancienne"), record("Version actuelle")],
    new Date(),
    { historical: true },
  );
  s.publish();
  assert.deepEqual(
    s.import(
      [record("Version ancienne"), record("Version actuelle")],
      new Date(),
      { historical: true },
    ),
    { added: 0, updated: 0, unchanged: 2 },
  );
  assert.equal(s.pendingCount(), 0);
  s.import([record("Version ancienne")]);
  assert.equal(s.pendingCount(), 1);
  assert.equal(s.list({ pending: true })[0].version, 3);
});

test("the generic file origin preserves revisions and their exact archived provenance", (t) => {
  const s = memory(t);
  const previous = { ...record(), origin: LEGACY_LIBRARY_IMPORT_ORIGIN };
  const current = { ...record("Version modifiée"), origin: FILE_IMPORT_ORIGIN };
  s.import([previous]);
  s.publish();
  const [{ id }] = s.list();
  const original = s.document(id, 1);
  const archivedMetadata = {
    title: "Contrôle",
    category: "travaux",
    status: "a_verifier",
    sourceDate: null,
    sourceUrl: null,
    origin: LEGACY_LIBRARY_IMPORT_ORIGIN,
    filename: previous.filename,
  };
  const archivedHash = createHash("sha256")
    .update(
      Buffer.concat([
        Buffer.from(JSON.stringify(archivedMetadata)),
        Buffer.from(previous.content),
      ]),
    )
    .digest("hex");
  assert.equal(original.hash, archivedHash);
  assert.equal(
    s.import([{ ...previous, origin: FILE_IMPORT_ORIGIN }]).unchanged,
    1,
  );
  assert.equal(s.import([current]).updated, 1);
  assert.equal(
    s.import([{ ...current, origin: LEGACY_LIBRARY_IMPORT_ORIGIN }]).unchanged,
    1,
  );
  assert.equal(
    s.import([{ ...previous, origin: FILE_IMPORT_ORIGIN }], new Date(), {
      historical: true,
    }).unchanged,
    1,
  );

  const dated = {
    ...current,
    sourceRevision: "archive",
    content: "Version datée",
  };
  assert.equal(s.import([dated]).updated, 1);
  assert.equal(
    s.import([{ ...dated, origin: LEGACY_LIBRARY_IMPORT_ORIGIN }]).unchanged,
    1,
  );
  assert.throws(
    () => s.import([{ ...dated, origin: "Archives partenaires" }]),
    /contenu différent/,
  );
  s.publish();
  assert.equal(s.document(id, 1).origin, LEGACY_LIBRARY_IMPORT_ORIGIN);
  assert.equal(s.document(id, 1).hash, original.hash);
  assert.equal(s.document(id, 2).origin, FILE_IMPORT_ORIGIN);
  assert.equal(s.document(id, 3).version, 3);
});

test("an installation can replace a historical display label without duplicating archived originals", (t) => {
  const previous = "Dépôt historique de test";
  const store = openStore(":memory:", previous);
  t.after(() => store.close());
  const archived = { ...record(), origin: previous };
  store.import([archived]);
  store.publish();
  const [document] = store.list();
  assert.equal(document.origin, FILE_IMPORT_ORIGIN);
  assert.equal(store.document(document.id).origin, FILE_IMPORT_ORIGIN);
  assert.equal(
    store.db.prepare("SELECT origin FROM revisions").get().origin,
    previous,
  );
  assert.deepEqual(
    store.import([{ ...archived, origin: FILE_IMPORT_ORIGIN }]),
    {
      added: 0,
      updated: 0,
      unchanged: 1,
    },
  );
});

test("SQLite restart and online backup retain originals, publications and daily schedule", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cahier-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "archive.sqlite");
  let s = openStore(path);
  s.import([record()]);
  s.publish({
    mode: "daily",
    date: "2026-10-24",
    now: new Date("2026-10-24T18:00:00Z"),
  });
  const id = s.list()[0].id;
  execFileSync(process.execPath, ["scripts/backup.ts", join(root, "backups")], {
    env: { ...process.env, DATA_DIR: root },
    cwd: new URL("..", import.meta.url),
  });
  s.close();
  s = openStore(path);
  assert.equal(s.getSetting("lastDailyDate"), "2026-10-24");
  assert.equal(s.publications().length, 1);
  s.close();
  const [backupName] = readdirSync(join(root, "backups"));
  assert.match(backupName, /^cahier-de-corpus-.*\.sqlite$/);
  const saved = openStore(join(root, "backups", backupName));
  assert.equal(saved.getSetting("lastDailyDate"), "2026-10-24");
  assert.equal(
    Buffer.from(saved.download(id, 1).blob).toString(),
    record().content,
  );
  saved.close();
});

test("imports remain private until publication; identical imports create no duplicate", (t) => {
  const s = memory(t);
  assert.deepEqual(s.import([record()]), {
    added: 1,
    updated: 0,
    unchanged: 0,
  });
  assert.equal(s.list().length, 0);
  assert.equal(s.document(s.list({ pending: true })[0].id), null);
  assert.deepEqual(s.import([record()]), {
    added: 0,
    updated: 0,
    unchanged: 1,
  });
  assert.equal(s.pendingCount(), 1);
  assert.equal(s.publish().count, 1);
  assert.equal(s.list().length, 1);
  assert.equal(s.pendingCount(), 0);
  assert.equal(s.publish(), null);
  assert.equal(s.publications().length, 1);
});

test("multiple revisions and corrections keep their exact originals and previous public version", (t) => {
  const s = memory(t);
  s.import([record()]);
  s.publish();
  const id = s.list()[0].id;
  s.import([record("# Contrôle\nRésultat corrigé.")]);
  s.import([record("# Contrôle\nRattachement indécidable.")]);
  assert.equal(s.list()[0].version, 1);
  assert.equal(s.document(id, 2), null);
  assert.equal(s.download(id, 3), undefined);
  s.publish();
  assert.equal(s.list()[0].version, 3);
  assert.deepEqual(
    s.document(id).versions.map((v) => v.version),
    [3, 2, 1],
  );
  assert.equal(
    Buffer.from(s.download(id, 1).blob).toString(),
    record().content,
  );
  assert.equal(s.publications()[0].changes[0].revisions, 2);
  assert.equal(s.document(id).status, "a_verifier");
});

test("a malformed batch is atomic and invalid source metadata is rejected", (t) => {
  const s = memory(t);
  for (const invalid of [
    { sourceKey: "../escape.md" },
    { sourceUrl: "javascript:alert(1)" },
    { sourceDate: "2026-02-30" },
    { sourceDate: "not-a-date" },
    { status: "decoded" },
    { dataBase64: "not base64" },
  ]) {
    assert.throws(() => s.import([record(), { ...record(), ...invalid }]));
    assert.equal(s.pendingCount(), 0);
  }
});

test("search matches accents, body text and categories", (t) => {
  const s = memory(t);
  s.import([record("# Étude\nLa répétition reste indécidable.")]);
  s.publish();
  assert.equal(
    s.list({ q: "etude repetition", category: "travaux" }).length,
    1,
  );
  assert.equal(s.list({ q: "inventé" }).length, 0);
  assert.equal(s.list({ category: "sources" }).length, 0);
});

test("20:00 Europe/Paris follows both DST transitions and midnight", () => {
  const expectations = [
    ["2026-03-28T12:00:00Z", "2026-03-28T19:00:00.000Z"],
    ["2026-03-29T12:00:00Z", "2026-03-29T18:00:00.000Z"],
    ["2026-10-24T12:00:00Z", "2026-10-24T18:00:00.000Z"],
    ["2026-10-25T12:00:00Z", "2026-10-25T19:00:00.000Z"],
    ["2026-10-24T18:00:00Z", "2026-10-25T19:00:00.000Z"],
    ["2026-12-31T23:30:00Z", "2027-01-01T19:00:00.000Z"],
  ];
  for (const [now, expected] of expectations)
    assert.equal(nextPublication(new Date(now)), expected);
  assert.equal(dueDate(new Date("2026-10-25T18:59:59Z")), "2026-10-24");
  assert.equal(dueDate(new Date("2026-10-25T19:00:00Z")), "2026-10-25");
});

test("daily publication fires at 20:00, catches up after downtime and is idempotent", (t) => {
  const s = memory(t);
  tick(s, new Date("2026-10-24T12:00:00Z"));
  s.import([record()]);
  assert.equal(tick(s, new Date("2026-10-24T17:59:59Z")), null);
  assert.equal(tick(s, new Date("2026-10-24T18:00:00Z")).count, 1);
  assert.equal(tick(s, new Date("2026-10-24T18:01:00Z")), null);
  s.import([record("Nouvelle version après 20 h.")]);
  assert.equal(tick(s, new Date("2026-10-24T21:00:00Z")), null);
  assert.equal(tick(s, new Date("2026-10-27T10:00:00Z")).date, "2026-10-26");
  assert.equal(tick(s, new Date("2026-10-27T11:00:00Z")), null);
  assert.equal(s.publications().length, 2);
  assert.equal(tick(s, new Date("2026-10-27T19:00:00Z")), null);
  assert.equal(s.getSetting("lastDailyDate"), "2026-10-27");
  assert.equal(s.publications().length, 2);
});

test("initialization before 20 h does not immediately publish imported content", (t) => {
  const s = memory(t);
  s.import([record()]);
  tick(s, new Date("2026-10-24T10:00:00Z"));
  assert.equal(s.list().length, 0);
  assert.equal(tick(s, new Date("2026-10-24T18:00:00Z")).count, 1);
});
