import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApp } from "../../server/app.ts";
import { accountLoginConfig } from "../../server/account-login.ts";
import {
  fixture,
  origin,
  email,
  config,
  token,
} from "../helpers/account-login.mjs";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const callbackIssuers = {
  github: "https://github.com/login/oauth",
  google: "https://accounts.google.com",
};

test("OAuth configuration is optional, complete, and restricted to a named email and HTTPS origin", async (t) => {
  assert.equal(accountLoginConfig({}), undefined);
  assert.equal(accountLoginConfig({ OAUTH_ADMIN_EMAIL: email }), undefined);
  for (const env of [
    { GITHUB_CLIENT_ID: "id" },
    { GOOGLE_CLIENT_SECRET: "secret" },
    { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" },
    {
      GITHUB_CLIENT_ID: "id",
      GITHUB_CLIENT_SECRET: "secret",
      OAUTH_ADMIN_EMAIL: "bad",
    },
  ])
    assert.throws(() => accountLoginConfig(env), /OAuth|OAUTH_ADMIN_EMAIL/);
  assert.equal(
    accountLoginConfig({
      OAUTH_ADMIN_EMAIL: " OWNER@EXAMPLE.COM ",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
    }).email,
    "owner@example.com",
  );
  const f = await fixture(t);
  for (const publicOrigin of [
    undefined,
    "http://example.com",
    "https://example.com/path",
  ])
    assert.throws(
      () =>
        createApp({
          store: f.store,
          token,
          accountLogin: config,
          publicOrigin,
        }),
      /HTTPS/,
    );
  assert.deepEqual((await (await f.get("/api/access")).json()).providers, [
    "github",
    "google",
  ]);
  assert.equal((await f.get("/api/auth/unknown/start")).status, 404);
  assert.equal((await f.get("/api/admin/status")).status, 401);
});

for (const provider of ["github", "google"]) {
  test(`${provider}: verified account gets an admin session; state persists, is single-use, and the identity is pinned`, async (t) => {
    const f = await fixture(t, {
      app: { siteName: "Archives & <Sources>" },
    });
    f.sessions.set("old", { role: "reader", expiry: Date.now() + 60000 });
    f.sessions.set("expired", { role: "reader", expiry: Date.now() - 1000 });
    const login = await f.start(provider);
    await f.restart();
    const response = await f.callback({
      ...login,
      cookie: `${login.cookie}; cahier_session=old`,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("location"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(
      response.headers.get("content-security-policy"),
      /default-src 'none'/,
    );
    const html = await response.text();
    assert.ok(html.includes("Archives &#38; &#60;Sources&#62;"));
    assert.ok(html.includes(`content="0;url=${origin}/"`));
    for (const sensitive of ["test-code", "upstream-access-token", "<script"])
      assert.equal(html.includes(sensitive), false);
    const sessionHeader = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("cahier_session="));
    assert.match(sessionHeader, /HttpOnly.*Secure.*SameSite=Strict/);
    assert.equal(sessionHeader.includes("upstream-access-token"), false);
    const cookie = sessionHeader.split(";")[0];
    assert.equal(
      (await (await f.get("/api/access", cookie)).json()).role,
      "admin",
    );
    assert.equal((await f.get("/api/admin/status", cookie)).status, 200);
    assert.equal(f.sessions.has("old"), false);
    assert.equal(f.sessions.has("expired"), false);
    assert.equal(
      f.store.db
        .prepare("SELECT subject FROM oauth_accounts WHERE provider=?")
        .get(provider).subject,
      "12345",
    );
    assert.equal(
      f.store.db.prepare("SELECT COUNT(*) AS n FROM oauth_states").get().n,
      0,
    );
    const calls = f.remote.calls.length;
    assert.match(
      (await f.callback(login)).headers.get("location"),
      /auth_error=failed/,
    );
    assert.equal(f.remote.calls.length, calls);
    assert.equal((await f.callback(await f.start(provider))).status, 200);
    f.remote.id = 99999;
    assert.match(
      (await f.callback(await f.start(provider))).headers.get("location"),
      /auth_error=failed/,
    );
    const logout = await fetch(
      (await f.get("/api/health")).url.replace("/api/health", "/api/session"),
      { method: "DELETE", headers: { cookie } },
    );
    assert.equal(logout.status, 200);
    assert.equal((await f.get("/api/admin/status", cookie)).status, 401);
  });

  test(`${provider}: rejects unverified, different, malformed or unavailable accounts without leaking errors`, async (t) => {
    const f = await fixture(t);
    const cases = [
      { email: "someone@example.com" },
      { verified: false },
      { email: null },
      { badToken: true },
      { fail: true },
      ...(provider === "github"
        ? [
            { id: null },
            { id: -1 },
            { malformedEmails: true },
            { deniedApi: true },
          ]
        : [
            { claims: { nonce: "wrong" } },
            { claims: { aud: "other-client" } },
            { claims: { iss: "https://attacker.example" } },
            { claims: { exp: 0 } },
            { badSignature: true },
            { claims: { sub: "" } },
          ]),
    ];
    for (const remote of cases) {
      Object.assign(
        f.remote,
        {
          email,
          verified: true,
          id: 12345,
          badToken: false,
          fail: false,
          malformedEmails: false,
          deniedApi: false,
          claims: {},
          badSignature: false,
        },
        remote,
      );
      const response = await f.callback(await f.start(provider));
      assert.equal(
        response.headers.get("location"),
        origin + "/?auth_error=failed",
        JSON.stringify(remote),
      );
      assert.equal(
        response.headers
          .getSetCookie()
          .some((value) => value.startsWith("cahier_session=")),
        false,
      );
      assert.equal(
        (await response.text()).includes("sensitive details"),
        false,
      );
    }
    assert.equal(f.sessions.size, 0);
  });
}

test("anonymous OAuth requests from a shared address cannot block a login under way", async (t) => {
  const f = await fixture(t, { app: { secureCookies: false } });
  const login = await f.start(); // Verifies HttpOnly, Secure and SameSite=Lax.
  for (let attempt = 0; attempt < 12; attempt++)
    assert.equal((await f.get("/api/auth/github/callback")).status, 302);
  for (const refused of [
    await f.get("/api/auth/github/callback"),
    await f.callback({ ...login, cookie: "cahier_oauth=incorrect" }),
    await f.callback({ ...login, state: "v1.forged" }),
  ]) {
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "60");
    assert.equal(refused.headers.get("set-cookie"), null);
  }
  for (let attempt = 0; attempt < 40; attempt++)
    assert.equal((await f.get("/api/auth/github/start")).status, 302);
  assert.equal(f.remote.calls.length, 0);
  // Unknown legacy states stop before the database once the quota is used.
  const reads = t.mock.method(f.store.db, "prepare");
  for (let attempt = 0; attempt < 5; attempt++)
    assert.equal(
      (await f.callback({ ...login, state: "unknown" })).status,
      429,
    );
  assert.equal(reads.mock.callCount(), 0);
  reads.mock.restore();

  const completed = await f.callback(login);
  assert.equal(completed.status, 200);
  const cleared = completed.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("cahier_oauth="));
  assert.match(cleared, /Path=\/api\/auth.*HttpOnly.*Secure.*SameSite=Lax/);
  assert.equal((await f.callback(await f.start("google"))).status, 200);
});

test("provider calls stay limited for each login state and for each address", async (t) => {
  let client = "192.0.2.1";
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await fixture(t, { app: { clientAddress: () => client } });
  f.remote.badToken = true;
  const login = await f.start();
  for (let attempt = 0; attempt < 3; attempt++)
    assert.equal((await f.callback(login)).status, 302);
  assert.equal(f.remote.calls.length, 3);
  assert.match(
    (await f.callback(login)).headers.get("location"),
    /auth_error=failed/,
  );
  // Returns without one usable code reach no provider and use no quota.
  const kept = await f.start();
  for (const query of ["error=access_denied", "x=1", "code=", "code=a&code=b"])
    for (let attempt = 0; attempt < 4; attempt++)
      assert.equal((await f.callback(kept, query)).status, 302);
  assert.equal(f.remote.calls.length, 3);
  assert.equal((await f.callback(kept)).status, 302);
  assert.equal(f.remote.calls.length, 4);

  for (let attempt = 4; attempt < 300; attempt++)
    assert.equal((await f.callback(await f.start())).status, 302);
  assert.equal(f.remote.calls.length, 300);
  f.remote.badToken = false;
  const waiting = await f.start();
  const challenge = f.remote.challenge;
  const legacy = {
    provider: "github",
    state: "legacy-state",
    cookie: "cahier_oauth=legacy-binding",
  };
  f.store.db
    .prepare("INSERT INTO oauth_states VALUES (?, 'github', ?, 'n', ?, ?)")
    .run(
      sha256(legacy.state),
      "v".repeat(64),
      sha256("legacy-binding"),
      now + 600_000,
    );
  for (const pending of [waiting, waiting, waiting, waiting, legacy]) {
    const blocked = await f.callback(pending);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "60");
    assert.equal(blocked.headers.get("set-cookie"), null);
  }
  assert.equal(f.remote.calls.length, 300);
  client = "192.0.2.2";
  assert.equal((await f.callback(await f.start())).status, 200);
  client = "192.0.2.1";
  // Both logins remain usable once the address quota is available again.
  now += 60_000;
  f.remote.challenge = challenge;
  assert.equal((await f.callback(waiting)).status, 200);
  f.remote.challenge = createHash("sha256")
    .update("v".repeat(64))
    .digest("base64url");
  assert.equal((await f.callback(legacy)).status, 200);
  assert.match(
    (await f.callback(legacy)).headers.get("location"),
    /auth_error=failed/,
  );
});

test("OAuth starts store nothing and leave expiry cleanup to authenticated callbacks", async (t) => {
  const now = Date.now();
  const f = await fixture(t);
  const db = f.store.db;
  db.prepare(
    "INSERT INTO oauth_states VALUES (?, 'github', 'v', 'n', 'b', ?)",
  ).run("expired-legacy", now - 1);
  db.prepare("INSERT INTO oauth_consumed_states VALUES (?, ?)").run(
    "expired-consumed",
    now - 1,
  );
  const legacy = db.prepare("SELECT state FROM oauth_states");
  const consumed = db.prepare(
    "SELECT state FROM oauth_consumed_states WHERE state = ?",
  );

  const login = await f.start();
  await f.start("google");
  assert.equal(legacy.all().length, 1);
  assert.ok(consumed.get("expired-consumed"));
  assert.equal(f.remote.calls.length, 0);

  const last = await f.start();
  assert.notEqual(last.state, login.state);
  assert.equal((await f.callback(last)).status, 200);
  assert.equal(legacy.all().length, 0);
  assert.equal(consumed.get("expired-consumed"), undefined);
});

test("OAuth refuses missing, mismatched, expired, denied and duplicate state before contacting providers", async (t) => {
  const f = await fixture(t);
  const login = await f.start();
  for (const altered of [
    { state: "" },
    { state: "x".repeat(257) },
    { state: "unknown" },
    { cookie: "" },
    { cookie: "cahier_oauth=incorrect" },
    { provider: "google" },
    { provider: "unknown" },
  ]) {
    assert.match(
      (await f.callback({ ...login, ...altered })).headers.get("location"),
      /auth_error=failed/,
    );
  }
  assert.match(
    (await f.callback(login, "code=test-code&state=duplicate")).headers.get(
      "location",
    ),
    /auth_error=failed/,
  );
  assert.match(
    (await f.callback(await f.start(), "error=access_denied")).headers.get(
      "location",
    ),
    /auth_error=failed/,
  );
  const expired = await f.start();
  const now = Date.now;
  try {
    Date.now = () => now() + 601000;
    assert.match(
      (await f.callback(expired)).headers.get("location"),
      /auth_error=failed/,
    );
  } finally {
    Date.now = now;
  }
  await f.start();
  assert.equal(
    f.store.db
      .prepare("SELECT state FROM oauth_states WHERE state=?")
      .get(sha256(expired.state)),
    undefined,
  );
  assert.equal(f.remote.calls.length, 0);
  for (let i = 0; i < 100; i++)
    f.store.db
      .prepare(
        "INSERT INTO oauth_states VALUES (?, 'github', 'v', 'n', 'b', ?)",
      )
      .run(`test-${i}`, Date.now() + 60000);
  assert.equal((await f.get("/api/auth/github/start")).status, 302);
});

for (const provider of ["github", "google"]) {
  test(`${provider}: accepts the provider's real callback issuer and rejects another issuer`, async (t) => {
    const f = await fixture(t);
    const response = await f.callback(
      await f.start(provider),
      `code=test-code&iss=${encodeURIComponent(callbackIssuers[provider])}`,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("location"), null);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(
      response.headers.get("content-security-policy"),
      /default-src 'none'/,
    );
    const html = await response.text();
    assert.ok(html.includes(`content="0;url=${origin}/"`));
    for (const sensitive of ["test-code", "upstream-access-token", "<script"])
      assert.equal(html.includes(sensitive), false);
    assert.equal(f.sessions.size, 1);
    const calls = f.remote.calls.length;
    const rejected = await f.callback(
      await f.start(provider),
      "code=test-code&iss=https%3A%2F%2Fattacker.example",
    );
    assert.equal(
      rejected.headers.get("location"),
      origin + "/?auth_error=failed",
    );
    assert.equal(f.remote.calls.length, calls);
    assert.equal(f.sessions.size, 1);
  });
}

test("anonymous starts and failed callbacks allocate no shared state; successful states stay single-use across restart", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 12; i++)
    assert.equal((await f.get("/api/auth/github/start")).status, 302);
  assert.equal((await f.get("/api/auth/google/start")).status, 302);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_states").get().n,
    0,
  );
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_consumed_states").get().n,
    0,
  );
  assert.equal(f.remote.calls.length, 0);
  f.remote.badToken = true;
  for (let i = 0; i < 5; i++)
    assert.match(
      (await f.callback(await f.start())).headers.get("location"),
      /auth_error=failed/,
    );
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_consumed_states").get().n,
    0,
  );
  f.remote.badToken = false;
  const login = await f.start("google");
  assert.equal((await f.callback(login)).status, 200);
  const calls = f.remote.calls.length;
  await f.restart();
  assert.match(
    (await f.callback(login)).headers.get("location"),
    /auth_error=failed/,
  );
  assert.equal(f.remote.calls.length, calls);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_consumed_states").get().n,
    1,
  );
});

test("an in-flight legacy OAuth state remains valid after an upgrade and mismatches cannot consume it", async (t) => {
  const { oauthState } = await import("../../server/oauth-state.ts");
  const f = await fixture(t),
    login = await f.start();
  const saved = oauthState(token).open(login.state),
    state = "legacy-fixture-state";
  f.store.db
    .prepare("INSERT INTO oauth_states VALUES (?,?,?,?,?,?)")
    .run(
      sha256(state),
      saved.provider,
      saved.verifier,
      saved.nonce,
      saved.binding,
      saved.expires,
    );
  assert.match(
    (
      await f.callback({ ...login, state, cookie: "cahier_oauth=wrong" })
    ).headers.get("location"),
    /auth_error=failed/,
  );
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_states").get().n,
    1,
  );
  assert.equal((await f.callback({ ...login, state })).status, 200);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM oauth_states").get().n,
    0,
  );
});
