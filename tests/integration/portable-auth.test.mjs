import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { createPortableAuth } from "../../server/portable/auth.ts";
import { initializePortableSchema } from "../../server/portable/schema.ts";

const publicOrigin = "https://corpus.example.test";
const adminToken = "fixture-admin-token-with-32-characters";
const readerToken = "fixture-reader-token-with-32-characters";
const initialClock = "2026-03-16T13:00:00.000Z";

async function fixture(t) {
  const db = openLocalSqlite();
  t.after(() => db.close());
  await initializePortableSchema(db);
  let now = Date.parse(initialClock);
  const config = {
    publicOrigin,
    adminToken,
    readerToken,
    clock: () => new Date(now),
  };
  return {
    db,
    config,
    auth: createPortableAuth(db, config),
    advance(milliseconds) {
      now += milliseconds;
    },
  };
}

function login(token, headers = {}) {
  return new Request(publicOrigin + "/api/session", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: publicOrigin,
      ...headers,
    },
    body: JSON.stringify({ token }),
  });
}

const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];
const session = (cookie) =>
  new Request(publicOrigin + "/api/session", { headers: { cookie } });

test("portable sessions preserve roles, persist only hashes, rotate credentials and expire", async (t) => {
  const { db, config, auth, advance } = await fixture(t);
  const unauthenticated = new Request(publicOrigin + "/api/session");
  assert.equal(await auth.role(unauthenticated), null);
  const bearer = new Request(publicOrigin + "/api/session", {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(await auth.role(bearer), "admin");
  assert.equal((await auth.login(login(readerToken), true)).status, 401);
  const reader = await auth.login(login(readerToken), false);
  const cookie = cookieOf(reader);
  assert.equal(reader.status, 200);
  assert.match(
    reader.headers.get("set-cookie"),
    /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/,
  );
  assert.equal(reader.headers.get("cache-control"), "private, no-store");
  assert.equal(await auth.role(session(cookie)), "reader");
  const [stored] = await db.query("SELECT id, role FROM cahier_sessions");
  assert.equal(
    stored.id,
    createHash("sha256").update(cookie.split("=")[1]).digest("hex"),
  );
  assert.equal(stored.role, "reader");
  const administrator = cookieOf(
    await auth.login(login(adminToken, { cookie }), true),
  );
  assert.equal(await auth.role(session(cookie)), null);
  assert.equal(await auth.role(session(administrator)), "admin");
  const rotated = createPortableAuth(db, {
    ...config,
    adminToken: adminToken + "-rotated",
  });
  assert.equal(await rotated.role(session(administrator)), null);
  assert.equal(await auth.role(session(administrator)), "admin");
  advance(8 * 60 * 60 * 1000);
  assert.equal(await auth.role(session(administrator)), null);
});

test("portable reader keys update last use and lose access immediately when revoked", async (t) => {
  const { auth, db, advance } = await fixture(t);
  const { key, grant } = await auth.grant({
    kind: "key",
    label: "  Lecteur fictif  ",
  });
  assert.equal(grant.label, "Lecteur fictif");
  assert.equal(grant.createdAt, initialClock);
  assert.equal(grant.email, null);
  await assert.rejects(() =>
    auth.grant({ kind: "google", email: "fixture@example.test" }),
  );
  const before = await auth.readers();
  assert.deepEqual(before, { grants: [grant], googleAvailable: false });
  const hashed = (await db.query("SELECT key_hash FROM cahier_grants"))[0]
    .key_hash;
  assert.equal(hashed, createHash("sha256").update(key).digest("hex"));
  assert.equal((await auth.login(login(key), true)).status, 401);
  advance(1000);
  const reader = cookieOf(await auth.login(login(key), false));
  assert.equal(await auth.role(session(reader)), "reader");
  assert.equal(
    (await auth.readers()).grants[0].lastUsedAt,
    "2026-03-16T13:00:01.000Z",
  );
  await auth.revoke(grant.id);
  assert.equal(await auth.role(session(reader)), null);
  assert.equal((await auth.login(login(key), false)).status, 401);
  assert.equal(
    (await auth.readers()).grants[0].revokedAt,
    "2026-03-16T13:00:01.000Z",
  );
});

test("portable auth rejects a revoked reader key without writing when throttled", async (t) => {
  const { auth, config, db } = await fixture(t);
  const { key, grant } = await auth.grant({
    kind: "key",
    label: "Lecteur révoqué",
  });
  await auth.revoke(grant.id);
  await db.execute(
    "INSERT INTO cahier_rate(bucket,hits,expires_at) VALUES (?,?,?)",
    ["portable-login", 60, "2026-03-16T13:01:00.000Z"],
  );
  const transactions = t.mock.method(db, "transaction");
  const writes = t.mock.method(db, "execute");

  const rejected = await createPortableAuth(db, config).login(
    login(key),
    false,
  );
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get("retry-after"), "60");
  assert.equal(rejected.headers.get("set-cookie"), null);
  assert.equal(transactions.mock.callCount(), 0);
  assert.equal(writes.mock.callCount(), 0);
});

test("portable auth rechecks a reader grant revoked after the lookup", async (t) => {
  const { auth, config, db } = await fixture(t);
  const { key, grant } = await auth.grant({
    kind: "key",
    label: "Lecteur concurrent",
  });
  const revokingAuth = createPortableAuth(
    {
      ...db,
      async query(sql, args) {
        const rows = await db.query(sql, args);
        if (rows.some((row) => row.id === grant.id))
          await auth.revoke(grant.id);
        return rows;
      },
    },
    config,
  );

  const rejected = await revokingAuth.login(login(key), false);
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get("set-cookie"), null);
});

test("an upgraded installation accepts its former browser session and revokes both cookies", async (t) => {
  const { db, config, auth } = await fixture(t);
  const current = cookieOf(await auth.login(login(readerToken), false));
  const former = cookieOf(await auth.login(login(adminToken), true)).replace(
    /^cahier_session=/,
    "ancien_session=",
  );
  const upgraded = createPortableAuth(db, {
    ...config,
    previousNamespace: "ancien",
  });
  assert.equal(await upgraded.role(session(former)), "admin");
  assert.equal(await upgraded.role(session(`${former}; ${current}`)), "reader");
  const logout = await upgraded.logout(session(`${former}; ${current}`));
  assert.deepEqual(
    logout.headers.getSetCookie().map((cookie) => cookie.split("=")[0]),
    ["cahier_session", "ancien_session"],
  );
  assert.equal(await upgraded.role(session(former)), null);
  assert.equal(await upgraded.role(session(current)), null);
});

test("portable auth refuses cross-site mutations and keeps throttling across instances", async (t) => {
  const { auth, config, db, advance } = await fixture(t);
  const { key } = await auth.grant({ kind: "key", label: "Lecteur limité" });
  const denied = await auth.login(
    login(adminToken, { origin: "https://other.example.test" }),
    true,
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("set-cookie"), null);
  const reader = cookieOf(await auth.login(login(readerToken), false));
  const crossSite = new Request(publicOrigin + "/api/session", {
    method: "DELETE",
    headers: { cookie: reader, "sec-fetch-site": "cross-site" },
  });
  assert.equal((await auth.logout(crossSite)).status, 403);
  assert.equal(await auth.role(session(reader)), "reader");
  const loggedOut = await auth.logout(session(reader));
  assert.match(loggedOut.headers.get("set-cookie"), /Max-Age=0; Secure/);
  assert.equal(await auth.role(session(reader)), null);
  for (let attempt = 0; attempt < 60; attempt++)
    assert.equal((await auth.login(login("invalid"), false)).status, 401);
  const reconstructed = createPortableAuth(db, config);
  assert.equal(
    (await reconstructed.login(login("another-invalid"), false)).status,
    429,
  );
  assert.equal((await reconstructed.login(login(key), false)).status, 200);
  const repeated = await reconstructed.login(login(key), false);
  assert.equal(repeated.status, 200);
  assert.equal(await reconstructed.role(session(cookieOf(repeated))), "reader");
  assert.equal(
    (await reconstructed.login(login(adminToken), true)).status,
    200,
  );
  advance(60_001);
  assert.equal(
    (await reconstructed.login(login("invalid"), false)).status,
    401,
  );
});
