import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { durableSessions } from "../../worker/storage.ts";
import { execFileSync } from "node:child_process";
import { zipEntries } from "../helpers/library-bundle.mjs";
import {
  relayIdentity,
  trustedRelayClientAddress,
} from "../../shared/relay-identity.ts";

async function fixture(t, options = {}) {
  const store = openStore();
  const token = randomBytes(32).toString("hex"),
    viewerToken = randomBytes(32).toString("hex");
  const server = createApp({ store, token, viewerToken, ...options }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options) => fetch(base + path, options);
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const post = (path, body, h = headers) =>
    request(path, { method: "POST", headers: h, body: JSON.stringify(body) });
  return { store, token, viewerToken, request, post, headers };
}
const record = {
  sourceKey: "releve.md",
  filename: "releve.md",
  content: "# Observation\nRaccord indécidable.",
};

test("Vercel origin can authenticate; unrelated origins, malformed origins and reader writes are refused", async (t) => {
  const { post, token, request, viewerToken } = await fixture(t, {
    publicOrigin: "https://cahier.example.test",
    secureCookies: true,
  });
  const login = await post(
    "/api/session",
    { token },
    {
      "content-type": "application/json",
      origin: "https://cahier.example.test",
    },
  );
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /Secure/);
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  assert.match(login.headers.get("set-cookie"), /SameSite=Strict/);
  for (const origin of [
    "null",
    "https://cahier.example.test.attacker.example",
    "https://other.vercel.app",
  ])
    assert.equal(
      (
        await post(
          "/api/session",
          { token },
          { "content-type": "application/json", origin },
        )
      ).status,
      403,
    );
  const reader = await post(
    "/api/session",
    { token: viewerToken },
    { "content-type": "application/json" },
  );
  const cookie = reader.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await post(
        "/api/admin/import",
        { documents: [record] },
        { "content-type": "application/json", cookie },
      )
    ).status,
    401,
  );
  assert.equal(
    (await request("/api/admin/session", { headers: { cookie } })).status,
    200,
  );
  assert.equal(
    (
      await (
        await request("/api/admin/session", { headers: { cookie } })
      ).json()
    ).authenticated,
    false,
  );
});

test("login throttling rejects repeated guesses but preserves valid keys behind a shared network", async (t) => {
  const { post, token, viewerToken } = await fixture(t);
  const created = await (
    await post("/api/admin/readers", { kind: "key", label: "Fixture" })
  ).json();
  for (let i = 0; i < 10; i++)
    assert.equal(
      (
        await post(
          "/api/session",
          { token: "wrong" },
          { "content-type": "application/json" },
        )
      ).status,
      401,
    );
  const limited = await post(
    "/api/session",
    { token: "still-wrong" },
    { "content-type": "application/json" },
  );
  assert.equal(limited.status, 429);
  assert.ok(!(await limited.text()).includes(token));
  for (const key of [token, viewerToken, created.key])
    assert.equal(
      (
        await post(
          "/api/session",
          { token: key },
          { "content-type": "application/json" },
        )
      ).status,
      200,
    );
  assert.equal(
    (
      await post(
        "/api/admin/session",
        { token },
        { "content-type": "application/json" },
      )
    ).status,
    200,
  );
});

test("anonymous requests from a shared address never block a valid key, an open session or logout", async (t) => {
  const { store, request, post, token, viewerToken, headers } =
    await fixture(t);
  const json = { "content-type": "application/json" };
  const { key, grant } = await (
    await post("/api/admin/readers", { kind: "key", label: "Fixture" })
  ).json();
  const open = async (path, value) => {
    const response = await post(path, { token: value }, json);
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  };
  const cookie = await open("/api/admin/session", token);
  const count = async (total, send) => {
    const statuses = {};
    for (let i = 0; i < total; i++) {
      const response = await send(i);
      statuses[response.status] = (statuses[response.status] || 0) + 1;
      await response.arrayBuffer();
    }
    return statuses;
  };
  const unknown = () => "cahier_session=" + randomBytes(32).toString("hex");

  // Unknown keys and unreadable or oversized bodies share the failure quota.
  assert.deepEqual(
    await count(5, () => post("/api/session", { token: "wrong" }, json)),
    { 401: 5 },
  );
  for (const [body, status] of [
    ["{", 400],
    [JSON.stringify({ token: "x".repeat(5000) }), 413],
  ])
    assert.equal(
      (await request("/api/session", { method: "POST", headers: json, body }))
        .status,
      status,
    );
  assert.deepEqual(
    await count(130, () => post("/api/session", { token: "wrong" }, json)),
    { 401: 3, 429: 127 },
  );
  const malformed = await request("/api/session", {
    method: "POST",
    headers: json,
    body: "{",
  });
  assert.equal(malformed.status, 429);
  assert.equal(malformed.headers.get("retry-after"), "60");
  assert.deepEqual(
    await count(130, (i) =>
      request("/api/admin/status", {
        headers: i % 2 ? { cookie: unknown() } : {},
      }),
    ),
    { 401: 120, 429: 10 },
  );
  assert.deepEqual(
    await count(130, () =>
      request("/api/admin/session", { headers: { cookie: unknown() } }),
    ),
    { 200: 130 },
  );

  assert.equal(
    (await request("/api/admin/status", { headers: { cookie } })).status,
    200,
  );
  assert.deepEqual(
    await (await request("/api/admin/session", { headers: { cookie } })).json(),
    { authenticated: true },
  );
  assert.equal((await request("/api/admin/status", { headers })).status, 200);
  await open("/api/session", viewerToken);
  await open("/api/admin/session", token);
  const used = () =>
    store.db
      .prepare("SELECT last_used_at AS at FROM reader_grants WHERE id=?")
      .get(grant.id).at;
  assert.equal(used(), null);
  await open("/api/session", key);
  assert.ok(used());
  assert.equal(
    (await request("/api/session", { method: "DELETE", headers: { cookie } }))
      .status,
    200,
  );
  assert.equal(
    (await request("/api/admin/session", { headers: { cookie } })).status,
    200,
  );
});

test("anonymous requests never reach the large JSON parser", async (t) => {
  const { request, headers } = await fixture(t);
  const send = (method, path, extra = {}) =>
    request(path, {
      method,
      headers: { "content-type": "application/json", ...extra },
      body: "{",
    });
  for (const path of ["/api/session", "/api/admin/session"]) {
    for (const method of ["PUT", "PATCH", "OPTIONS"]) {
      const response = await send(method, path);
      assert.ok([200, 404].includes(response.status), `${method} ${path}`);
      await response.arrayBuffer();
    }
    assert.equal((await send("DELETE", path)).status, 200);
  }
  assert.equal((await send("POST", "/api/health")).status, 404);
  // An administrator's malformed body is still read and refused.
  assert.equal((await send("POST", "/api/admin/import", headers)).status, 400);
});

test("each valid key and each administrator session keeps its own request quota", async (t) => {
  const { store, request, post, token, viewerToken } = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const json = { "content-type": "application/json" };
  const login = (value) => post("/api/session", { token: value }, json);
  const { key, grant } = await (
    await post("/api/admin/readers", { kind: "key", label: "Fixture" })
  ).json();
  const cookieOf = (response) =>
    response.headers.get("set-cookie").split(";")[0];

  const first = cookieOf(await login(token));
  const second = cookieOf(await login(token));
  const status = async (cookie) => {
    const response = await request("/api/admin/status", {
      headers: { cookie },
    });
    await response.arrayBuffer();
    return response.status;
  };
  for (let i = 0; i < 120; i++) assert.equal(await status(first), 200);
  assert.equal(await status(first), 429);
  assert.equal(await status(second), 200);

  for (let i = 0; i < 120; i++) assert.equal((await login(key)).status, 200);
  store.db
    .prepare("UPDATE reader_grants SET last_used_at=NULL WHERE id=?")
    .run(grant.id);
  const limited = await login(key);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("set-cookie"), null);
  // A refused login writes nothing.
  assert.equal(
    store.db
      .prepare("SELECT last_used_at AS at FROM reader_grants WHERE id=?")
      .get(grant.id).at,
    null,
  );
  assert.equal((await login(viewerToken)).status, 200);
  assert.equal((await login(token)).status, 200);

  now += 60_000;
  assert.equal((await login(key)).status, 200);
  assert.equal(await status(first), 200);
});

test("signed relay identities isolate session and cookie-admin request quotas", async (t) => {
  const secret = randomBytes(32).toString("hex");
  const { request, post, token } = await fixture(t, {
    clientAddress: (req) =>
      trustedRelayClientAddress(req.headers, req.socket.remoteAddress, secret),
  });
  const json = { "content-type": "application/json" };
  const first = { ...json, ...relayIdentity("192.0.2.1", secret) };
  const second = { ...json, ...relayIdentity("192.0.2.2", secret) };

  for (let i = 0; i < 120; i++)
    assert.equal((await post("/api/session", { token }, first)).status, 200);
  assert.equal((await post("/api/session", { token }, first)).status, 429);
  const login = await post("/api/session", { token }, second);
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];

  for (let i = 0; i < 120; i++)
    assert.equal(
      (await request("/api/admin/status", { headers: first })).status,
      401,
    );
  assert.equal(
    (await request("/api/admin/status", { headers: first })).status,
    429,
  );
  assert.equal(
    (
      await request("/api/admin/status", {
        headers: { ...second, cookie },
      })
    ).status,
    200,
  );
});

test("admin key index work has its own request budget before parsing", async (t) => {
  let client = "192.0.2.1";
  const { request, post, token, headers } = await fixture(t, {
    clientAddress: () => client,
  });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const path = "/api/admin/search-index";
  const step = (h = headers) => post(path, { action: "step" }, h);

  // This fixture has no corpus: reaching the handler returns 404.
  for (let i = 0; i < 1_200; i++) {
    const response = await step();
    assert.equal(response.status, 404);
    await response.body?.cancel();
  }
  const limited = await request(path, { method: "POST", headers, body: "{" });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await request("/api/admin/status", { headers })).status, 200);
  assert.equal(
    (await post("/api/admin/import", { documents: [record] })).status,
    200,
  );

  const json = { "content-type": "application/json" };
  const login = await post("/api/session", { token }, json);
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  assert.equal((await step({ ...json, cookie })).status, 404);
  assert.equal((await step(json)).status, 401);

  client = "192.0.2.2";
  assert.equal((await step()).status, 404);
  client = "192.0.2.1";
  now += 60_000;
  assert.equal((await step()).status, 404);
});

test("a cookie-authenticated administrator can import all 1,000 records in one window", async (t) => {
  const { post, store, token, viewerToken } = await fixture(t);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const json = { "content-type": "application/json" };
  const cookieFor = async (key) => {
    const login = await post("/api/session", { token: key }, json);
    assert.equal(login.status, 200);
    return login.headers.getSetCookie()[0].split(";")[0];
  };

  const cookie = await cookieFor(token);
  for (let i = 0; i < 1_000; i++) {
    const imported = await post(
      "/api/admin/import",
      {
        documents: [{ ...record, sourceKey: `manifest/${i}.md` }],
        historical: true,
      },
      { ...json, cookie },
    );
    assert.equal(imported.status, 200, `manifest record ${i + 1}`);
    await imported.body?.cancel();
  }
  assert.equal(store.pendingCount(), 1_000);

  const reader = await cookieFor(viewerToken);
  const denied = await post(
    "/api/admin/import",
    { documents: [record] },
    { ...json, cookie: reader },
  );
  assert.equal(denied.status, 401);
  assert.equal(store.pendingCount(), 1_000);
});

test("concurrent imports and publications create only one immutable version and one publication", async (t) => {
  const { post, store, request, headers } = await fixture(t);
  const responses = await Promise.all(
    Array.from({ length: 15 }, () =>
      post("/api/admin/import", { documents: [record] }),
    ),
  );
  assert.ok(responses.every((r) => r.status === 200));
  assert.equal(store.pendingCount(), 1);
  const results = await Promise.all(
    Array.from({ length: 10 }, async () =>
      (await post("/api/admin/publish", {})).json(),
    ),
  );
  assert.equal(results.filter((r) => r.publication).length, 1);
  assert.equal(store.publications().length, 1);
  const id = store.list()[0].id;
  assert.equal(
    (await request(`/api/documents/${id}?version=0`, { headers })).status,
    400,
  );
  assert.equal(
    (await request(`/api/documents/${id}/download/-1`, { headers })).status,
    400,
  );
  assert.equal(
    (await request(`/api/documents/${id}/download/99`, { headers })).status,
    404,
  );
  assert.equal(
    (await request("/api/documents/missing", { headers })).status,
    404,
  );
  assert.equal((await request("/api/unknown", { headers })).status, 404);
  const overview = await (await request("/api/overview", { headers })).json();
  assert.equal(overview.documents, 1);
  assert.equal(overview.revisions, 1);
  assert.equal(overview.timezone, "Europe/Paris");
});

test("HTTP ZIP import accepts exact originals and rejects corrupt archives without partial updates", async (t) => {
  const { request, headers, store, post } = await fixture(t);
  const archive = execFileSync("python3", [
    "-c",
    'import io,zipfile,sys; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); z.writestr("journal_veille.md","# Veille\\nAucune conclusion nouvelle."); z.close(); sys.stdout.buffer.write(b.getvalue())',
  ]);
  const upload = (body) =>
    request("/api/admin/import-zip", {
      method: "POST",
      headers: {
        authorization: headers.authorization,
        "content-type": "application/zip",
      },
      body,
    });
  assert.equal((await upload(archive)).status, 200);
  assert.equal(store.pendingCount(), 1);
  assert.equal((await upload(Buffer.from("corrupted"))).status, 400);
  assert.equal((await post("/api/admin/import-zip", {})).status, 400);
  assert.equal(
    (
      await post("/api/admin/import", {
        documents: [record, { ...record, sourceKey: "../bad.md" }],
      })
    ).status,
    400,
  );
  assert.equal(store.pendingCount(), 1);
  assert.equal((await request("/api/admin/status", { headers })).status, 200);
});

test("ZIP corruption in the last entry rejects the entire HTTP import before any write", async (t) => {
  const { request, headers, store } = await fixture(t);
  const bodies = [
    Buffer.from("Premier original fictif"),
    Buffer.from("Dernier original fictif"),
  ];
  const archive = zipEntries(
    bodies.map((body, i) => [`audit-${i}.md`, body.toString("base64")]),
  );
  const corrupted = Buffer.from(archive);
  const offset = corrupted.indexOf(bodies[1]);
  assert.ok(offset > 0);
  corrupted[offset] ^= 1;
  const upload = (body) =>
    request("/api/admin/import-zip", {
      method: "POST",
      headers: {
        authorization: headers.authorization,
        "content-type": "application/zip",
      },
      body,
    });
  const rejected = await upload(corrupted);
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /CRC/);
  assert.equal(store.pendingCount(), 0);
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM documents").get().n,
    0,
  );
  assert.equal((await upload(archive)).status, 200);
  assert.equal(store.pendingCount(), 2);
});

test("JSON export preserves source text and never includes authentication material", async (t) => {
  const { post, request, headers, token, viewerToken } = await fixture(t);
  await post("/api/admin/import", {
    documents: [
      { ...record, title: 'A & B <script> "test"', sourceRevision: "v1" },
    ],
    historical: true,
  });
  await post("/api/admin/publish", {});
  const raw = await (await request("/api/export", { headers })).text();
  assert.ok(!raw.includes(token));
  assert.ok(!raw.includes(viewerToken));
  const exported = JSON.parse(raw);
  assert.equal(exported.documents[0].title, 'A & B <script> "test"');
  assert.equal(exported.documents[0].sourceRevision, "v1");
});

test("durable session store survives reconstruction, prunes expiry and invalidates rotated keys", (t) => {
  const store = openStore();
  t.after(() => store.close());
  const sessions = durableSessions(store.db, "epoch-1");
  sessions.set("private-session", {
    role: "reader",
    expiry: Date.now() + 10000,
  });
  assert.equal(
    durableSessions(store.db, "epoch-1").get("private-session").role,
    "reader",
  );
  assert.equal(
    durableSessions(store.db, "epoch-2").get("private-session"),
    undefined,
  );
  sessions.set("expired", { role: "admin", expiry: 0 });
  sessions.prune();
  assert.equal(sessions.get("expired"), undefined);
  assert.equal(
    store.db
      .prepare("SELECT id FROM sessions")
      .get()
      .id.includes("private-session"),
    false,
  );
  sessions.delete("private-session");
  assert.equal(sessions.get("private-session"), undefined);
});

test("missing or identical application keys fail closed", (t) => {
  const store = openStore();
  t.after(() => store.close());
  for (const token of [undefined, "", "short"])
    assert.throws(() => createApp({ store, token }), /Clés/);
  const token = randomBytes(32).toString("hex");
  assert.throws(() => createApp({ store, token, viewerToken: token }), /Clés/);
});
