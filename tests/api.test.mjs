import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../server/store.ts";
import { createApp } from "../server/app.ts";
import { randomBytes } from "node:crypto";

test("private archives require a reader session and only administrators can change them", async (t) => {
  const store = openStore(),
    token = randomBytes(32).toString("hex"),
    viewerToken = randomBytes(32).toString("hex");
  store.import([
    {
      sourceKey: "private.md",
      filename: "private.md",
      content: "# Archive privée\nTexte original.",
    },
  ]);
  store.publish();
  const id = store.list()[0].id;
  const server = createApp({ store, token, viewerToken }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of [
    "/api/documents",
    `/api/documents/${id}`,
    `/api/documents/${id}/download/1`,
    "/api/overview",
    "/api/export",
    "/api/publications",
  ]) {
    assert.equal((await fetch(base + path)).status, 401, path);
  }
  for (const path of ["/API/documents", "/FEED.xml"])
    assert.notEqual((await fetch(base + path)).status, 200, path);
  assert.equal((await fetch(base + "/api/health")).status, 200);
  const login = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: viewerToken }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  for (const headers of [{}, { cookie }, { authorization: `Bearer ${token}` }])
    for (const method of ["GET", "HEAD"])
      for (const path of ["/feed.xml", "/feed.xml/?refresh=1"]) {
        const gone = await fetch(base + path, { method, headers });
        assert.equal(gone.status, 410);
        assert.equal(await gone.text(), "");
        assert.match(gone.headers.get("cache-control"), /no-store/);
      }
  assert.equal(
    (await fetch(base + "/api/documents", { headers: { cookie } })).status,
    200,
  );
  assert.equal(
    (await fetch(base + "/api/export", { headers: { cookie } })).status,
    200,
  );
  assert.equal(
    (await fetch(base + "/api/admin/status", { headers: { cookie } })).status,
    401,
  );
  assert.equal(
    (
      await fetch(base + "/api/admin/publish", {
        method: "POST",
        headers: { cookie },
      })
    ).status,
    401,
  );
  const readerAdminLogin = await fetch(base + "/api/admin/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: viewerToken }),
  });
  assert.equal(readerAdminLogin.status, 401);
});

test("authenticated import, public visibility, secure originals, export and re-import", async (t) => {
  const store = openStore(),
    token = randomBytes(32).toString("hex");
  const app = createApp({ store, token, privateMode: false });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options) => fetch(base + path, options);
  const post = (path, body, headers = {}) =>
    request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const auth = { authorization: `Bearer ${token}` };
  const docs = {
    documents: [
      {
        sourceKey: "rapport.md",
        filename: "rapport.md",
        content: "# Rapport\nPas de traduction validée.",
      },
      {
        sourceKey: "atlas.html",
        filename: "atlas.html",
        content: "<script>alert(1)</script>",
      },
    ],
  };
  assert.equal((await post("/api/admin/import", docs)).status, 401);
  assert.equal(
    (await post("/api/admin/session", { token: "invalid" })).status,
    401,
  );
  assert.equal(
    (
      await post("/api/admin/import", docs, {
        ...auth,
        origin: "https://attacker.invalid",
      })
    ).status,
    403,
  );
  const login = await post("/api/admin/session", { token });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  assert.match(login.headers.get("set-cookie"), /SameSite=Strict/);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await post("/api/admin/import", docs, { cookie })).status, 200);
  assert.deepEqual(await (await request("/api/documents")).json(), []);
  assert.equal((await request("/api/export")).status, 200);
  assert.equal(
    (await (await request("/api/export")).json()).documents.length,
    0,
  );
  assert.equal((await post("/api/admin/publish", {}, { cookie })).status, 200);
  const published = await (await request("/api/documents")).json();
  assert.equal(published.length, 2);
  const html = published.find((d) => d.filename === "atlas.html");
  const download = await request(`/api/documents/${html.id}/download/1`);
  assert.match(download.headers.get("content-disposition"), /attachment/);
  assert.match(
    download.headers.get("content-type"),
    /application\/octet-stream/,
  );
  assert.equal(await download.text(), "<script>alert(1)</script>");
  assert.equal(
    (await request(`/api/documents/${html.id}?version=bad`)).status,
    400,
  );
  const exported = await (await request("/api/export")).json();
  assert.equal(exported.documents.length, 2);
  const recovered = openStore();
  t.after(() => recovered.close());
  recovered.import(exported.documents);
  recovered.publish();
  assert.equal(recovered.list().length, 2);
  assert.deepEqual(
    recovered
      .list()
      .map((d) => d.hash)
      .sort(),
    store
      .list()
      .map((d) => d.hash)
      .sort(),
  );
  assert.equal((await request("/api/health")).status, 200);
  assert.equal(
    (
      await request("/api/admin/session", {
        method: "DELETE",
        headers: { cookie },
      })
    ).status,
    200,
  );
  assert.equal((await post("/api/admin/publish", {}, { cookie })).status, 401);
});

for (const role of ["reader", "admin"]) {
  test(`${role} sessions expire after eight hours without sliding and reconnecting invalidates the previous cookie`, async (t) => {
    const store = openStore();
    const token = randomBytes(32).toString("hex");
    const viewerToken = randomBytes(32).toString("hex");
    const server = createApp({ store, token, viewerToken }).listen(
      0,
      "127.0.0.1",
    );
    await once(server, "listening");
    t.after(() => {
      server.close();
      store.close();
    });
    let now = Date.now();
    const started = now;
    t.mock.method(Date, "now", () => now);
    const base = `http://127.0.0.1:${server.address().port}`;
    const login = async (cookie = "") => {
      const response = await fetch(base + "/api/session", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ token: role === "admin" ? token : viewerToken }),
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("set-cookie"), /Max-Age=28800/);
      return response.headers.get("set-cookie").split(";")[0];
    };
    const access = async (cookie) => {
      const response = await fetch(base + "/api/documents", {
        headers: { cookie },
      });
      assert.equal(response.headers.get("set-cookie"), null);
      return response.status;
    };
    const first = await login();
    now = started + 8 * 3600000 - 1;
    assert.equal(await access(first), 200);
    now++;
    assert.equal(await access(first), 401);
    const second = await login(first);
    assert.notEqual(second, first);
    assert.equal(await access(second), 200);
    now += 60000;
    const third = await login(second);
    assert.notEqual(third, second);
    assert.equal(await access(second), 401);
    assert.equal(await access(third), 200);
  });
}
