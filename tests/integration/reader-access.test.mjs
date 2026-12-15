import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { ReaderAccess } from "../../server/reader-access.ts";
import { durableSessions } from "../../worker/storage.ts";
import { managedKeysContract } from "../helpers/reader-access.mjs";
import { fixture, email, token } from "../helpers/account-login.mjs";

test("individual reader keys enforce roles, one-time disclosure, CSRF protection and immediate revocation", async (t) => {
  const store = openStore();
  const server = createApp({
    store,
    token,
    viewerToken: "legacy-reader-".repeat(4),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const request = (path, options) =>
    fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const { issued } = await managedKeysContract(
    request,
    token,
    "legacy-reader-".repeat(4),
  );
  const row = store.db
    .prepare("SELECT key_hash FROM reader_grants WHERE id=?")
    .get(issued.grant.id);
  assert.equal(
    row.key_hash,
    createHash("sha256").update(issued.key).digest("hex"),
  );
});

test("reader grants reject malformed inputs, role escalation, duplicate emails and the admin account; active capacity is bounded", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const readers = new ReaderAccess(store.db, email);
  assert.deepEqual(readers.list(), []);
  for (const value of [
    null,
    {},
    { kind: "key", label: " " },
    { kind: "key", label: "x".repeat(101) },
    { kind: "key", label: "x", role: "admin" },
    { kind: "google", email: "invalid" },
    { kind: "google", email: email.toUpperCase() },
    { kind: "github", email: "reader@example.com" },
  ])
    assert.throws(() => readers.create(value));
  const invited = readers.create({
    kind: "google",
    email: " READER@EXAMPLE.COM ",
  });
  assert.equal(invited.grant.email, "reader@example.com");
  assert.equal(invited.key, undefined);
  assert.throws(
    () => readers.create({ kind: "google", email: "reader@example.com" }),
    /déjà autorisé/,
  );
  for (let i = 1; i < 100; i++)
    readers.create({ kind: "key", label: `Reader ${i}` });
  assert.throws(
    () => readers.create({ kind: "key", label: "Excess" }),
    /100 accès/,
  );
  readers.revoke(invited.grant.id);
  const renewed = readers.create({
    kind: "google",
    email: "reader@example.com",
  });
  assert.notEqual(renewed.grant.id, invited.grant.id);
  assert.equal(readers.active(invited.grant.id), false);
  for (const invalid of [null, "wrong", `cahier_read_${"a".repeat(43)}`])
    assert.equal(readers.key(invalid), undefined);
});

test("managed durable sessions survive reconstruction, remain invisible to older Workers and follow logout, expiry and credential epochs", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const sessions = durableSessions(store.db, "current-test-credentials");
  const value = {
    role: "reader",
    expiry: Date.now() + 60000,
    grantId: "individual-reader",
  };
  sessions.set("managed", value);
  assert.deepEqual(
    durableSessions(store.db, "current-test-credentials").get("managed"),
    value,
  );
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n,
    0,
  );
  assert.equal(
    durableSessions(store.db, "different-test-credentials").get("managed"),
    undefined,
  );
  sessions.set("managed", { role: "admin", expiry: Date.now() + 60000 });
  assert.equal(sessions.get("managed").grantId, undefined);
  sessions.set("managed", value);
  sessions.delete("managed");
  assert.equal(sessions.get("managed"), undefined);
  sessions.set("expired", { ...value, expiry: Date.now() - 1000 });
  sessions.prune();
  assert.equal(sessions.get("expired"), undefined);
  sessions.set("rotated", value);
  durableSessions(store.db, "changed-credentials").prune();
  assert.equal(sessions.get("rotated"), undefined);
});

test("Google readers are individually authorized and pinned without changing the administrator or allowing GitHub reader logins", async (t) => {
  const f = await fixture(t);
  const readers = new ReaderAccess(f.store.db, email);
  const invite = readers.create({
    kind: "google",
    email: "reader@example.com",
  });
  const login = async (provider = "google") =>
    f.callback(await f.start(provider));
  f.remote.email = "reader@example.com";
  f.remote.id = 222;
  f.remote.verified = false;
  assert.equal((await login()).status, 302);
  f.remote.verified = true;
  assert.equal((await login("github")).status, 302);
  const response = await login();
  assert.equal(response.status, 200);
  const cookie = response.headers
    .getSetCookie()
    .find((c) => c.startsWith("cahier_session="))
    .split(";")[0];
  assert.equal(
    (await (await f.get("/api/access", cookie)).json()).role,
    "reader",
  );
  assert.equal((await f.get("/api/admin/readers", cookie)).status, 401);
  await f.restart();
  assert.equal(
    (await (await f.get("/api/access", cookie)).json()).allowed,
    true,
  );
  f.remote.id = 333;
  assert.equal((await login()).status, 302);
  f.remote.id = 222;
  const pending = await f.start("google");
  readers.revoke(invite.grant.id);
  assert.equal((await f.callback(pending)).status, 302);
  assert.equal(
    (await (await f.get("/api/access", cookie)).json()).allowed,
    false,
  );
  readers.create({ kind: "google", email: "reader@example.com" });
  assert.equal(
    (await (await f.get("/api/access", cookie)).json()).allowed,
    false,
  );
  assert.equal((await login()).status, 200);
  f.remote.email = email;
  f.remote.id = 12345;
  const adminResponse = await login();
  const adminCookie = adminResponse.headers
    .getSetCookie()
    .find((c) => c.startsWith("cahier_session="))
    .split(";")[0];
  assert.equal(
    (await (await f.get("/api/access", adminCookie)).json()).role,
    "admin",
  );
  f.remote.email = "stranger@example.com";
  assert.equal((await login()).status, 302);
});
