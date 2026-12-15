import assert from "node:assert/strict";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sqliteSessions } from "../../server/sqlite-sessions.ts";
import { openStore } from "../../server/store.ts";

test("SQLite sessions survive startup with the same keys and expire on rotation", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cahier-session-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "sessions.sqlite");
  const id = randomBytes(32).toString("hex");
  const reader = randomBytes(32).toString("hex");
  const first = openStore(path);
  const session = { role: "admin", expiry: Date.now() + 60_000 };
  const delegated = { ...session, role: "reader", grantId: "fixture" };
  try {
    const sessions = sqliteSessions(first.db, "first configuration");
    sessions.set(id, session);
    sessions.set(reader, delegated);
  } finally {
    first.db.close();
  }
  const restarted = openStore(path);
  t.after(() => restarted.db.close());
  const sessions = sqliteSessions(restarted.db, "first configuration");
  assert.deepEqual(sessions.get(id), session);
  assert.deepEqual(sessions.get(reader), delegated);
  sessions.delete(reader);
  assert.equal(sessions.get(reader), undefined);
  const rotated = sqliteSessions(restarted.db, "second configuration");
  assert.equal(rotated.get(id), undefined);
  rotated.prune();
  assert.equal(sessions.get(id), undefined);
});

test("SQLite upgrades legacy administrator and delegated reader sessions issued with the current credentials", (t) => {
  const { db } = openStore();
  t.after(() => db.close());
  const credentials = "current configuration";
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const legacyEpoch = digest(credentials);
  db.exec(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, role TEXT NOT NULL, expiry INTEGER NOT NULL)",
  );
  db.exec(
    "CREATE TABLE reader_sessions (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, grant_id TEXT NOT NULL, expiry INTEGER NOT NULL)",
  );
  const admin = { role: "admin", expiry: Date.now() + 60_000 };
  const reader = { ...admin, role: "reader", grantId: "fixture-grant" };
  const insertAdmin = db.prepare("INSERT INTO sessions VALUES (?,?,?,?)");
  insertAdmin.run(
    digest("administrator"),
    legacyEpoch,
    admin.role,
    admin.expiry,
  );
  insertAdmin.run(
    digest("expired"),
    legacyEpoch,
    admin.role,
    Date.now() - 1000,
  );
  const insertReader = db.prepare(
    "INSERT INTO reader_sessions VALUES (?,?,?,?)",
  );
  insertReader.run(
    digest("delegated"),
    legacyEpoch,
    reader.grantId,
    reader.expiry,
  );
  insertReader.run(
    digest("rotated"),
    digest("previous configuration"),
    reader.grantId,
    reader.expiry,
  );

  const sessions = sqliteSessions(db, credentials);
  sessions.prune();
  assert.deepEqual(sessions.get("administrator"), admin);
  assert.deepEqual(sessions.get("delegated"), reader);
  assert.equal(sessions.get("expired"), undefined);
  assert.equal(sessions.get("rotated"), undefined);
  const { value: salt } = db
    .prepare("SELECT value FROM settings WHERE key='portableSessionEpochSalt'")
    .get();
  const epoch = scryptSync(credentials, salt, 32).toString("hex");
  assert.deepEqual(
    db
      .prepare(
        "SELECT epoch FROM sessions UNION ALL SELECT epoch FROM reader_sessions",
      )
      .all()
      .map((row) => row.epoch),
    [epoch, epoch],
  );
  assert.deepEqual(sqliteSessions(db, credentials).get("delegated"), reader);
});
