import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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
