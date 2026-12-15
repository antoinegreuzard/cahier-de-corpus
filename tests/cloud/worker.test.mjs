import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCloud } from "../helpers/cloud.mjs";
import { dueDate } from "../../server/schedule.ts";

test("Cloudflare OAuth: provider configuration and pending logins survive a complete runtime restart", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "maria-cloud-oauth-"));
  const oauth = {
    OAUTH_ADMIN_EMAIL: "admin@example.test",
    GITHUB_CLIENT_ID: "test-client",
    GITHUB_CLIENT_SECRET: "test-secret",
  };
  let { mf, admin, reader } = createCloud({ persistence, oauth });
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const request = (path, options) =>
    mf.dispatchFetch("http://localhost" + path, {
      redirect: "manual",
      ...options,
    });
  assert.deepEqual((await (await request("/api/access")).json()).providers, [
    "github",
  ]);
  assert.equal((await request("/api/auth/google/start")).status, 404);
  const response = await request("/api/auth/github/start");
  assert.equal(response.status, 302);
  const state = new URL(response.headers.get("location")).searchParams.get(
    "state",
  );
  const cookie = response.headers.get("set-cookie").split(";")[0];
  await mf.dispose();
  mf = createCloud({ persistence, admin, reader, oauth }).mf;
  await request("/api/health");
  const storage = await mf.unsafeGetDurableObjectStorage(
    "lettre-maria",
    "MariaArchive",
    { name: "lettre-maria" },
  );
  assert.equal(
    (await storage.exec("SELECT COUNT(*) AS count FROM oauth_states"))[0].count,
    0,
  );
  const callback = await request(
    `/api/auth/github/callback?state=${state}&error=access_denied`,
    { headers: { cookie } },
  );
  assert.equal(
    callback.headers.get("location"),
    "https://cahier.example.test/?auth_error=failed",
  );
  assert.equal(
    (await storage.exec("SELECT COUNT(*) AS count FROM oauth_states"))[0].count,
    0,
  );
  assert.equal((await (await request("/api/access")).json()).allowed, false);
});

test("Cloudflare runtime: private routes, assets, chunked files, persistent sessions and publication", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "maria-cloud-"));
  let { mf, admin, reader } = createCloud({ persistence });
  t.after(async () => {
    await mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  const request = (path, options = {}) =>
    mf.dispatchFetch("http://localhost" + path, options);
  const auth = {
    authorization: `Bearer ${admin}`,
    "content-type": "application/json",
  };
  const post = (path, body, headers = auth) =>
    request(path, { method: "POST", headers, body: JSON.stringify(body) });
  await t.test(
    "old UI redirects to the main domain, private contents remain inaccessible",
    async () => {
      const html = await request("/corpus?path=folder%2F", {
        redirect: "manual",
      });
      assert.equal(html.status, 307);
      assert.equal(
        html.headers.get("location"),
        "https://cahier.example.test/corpus?path=folder%2F",
      );
      assert.equal(await html.text(), "");
      assert.equal((await request("/connection.css")).status, 200);
      for (const path of ["/api/documents", "/api/overview", "/api/export"])
        assert.equal((await request(path)).status, 401);
      assert.equal((await request("/api/health")).status, 200);
      for (const headers of [{}, auth])
        for (const method of ["GET", "HEAD"])
          for (const path of ["/feed.xml", "/feed.xml/?refresh=1"]) {
            const gone = await request(path, { method, headers });
            assert.equal(gone.status, 410);
            assert.equal(await gone.text(), "");
            assert.match(gone.headers.get("cache-control"), /no-store/);
          }
    },
  );
  let cookie, id;
  await t.test("a reader can log in but cannot write", async () => {
    const login = await post(
      "/api/session",
      { token: reader },
      {
        "content-type": "application/json",
        origin: "https://cahier.example.test",
      },
    );
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal(
      (await request("/api/documents", { headers: { cookie } })).status,
      200,
    );
    assert.equal(
      (
        await post(
          "/api/admin/publish",
          {},
          { cookie, "content-type": "application/json" },
        )
      ).status,
      401,
    );
  });
  const bytes = Buffer.alloc(3 * 1024 * 1024, 0xa5);
  await t.test(
    "an original larger than the Cloudflare row limit is stored and downloaded exactly",
    async () => {
      const result = await post("/api/admin/import", {
        documents: [
          {
            sourceKey: "atlas.pdf",
            filename: "atlas.pdf",
            dataBase64: bytes.toString("base64"),
          },
        ],
      });
      assert.equal(result.status, 200, await result.clone().text());
      assert.deepEqual(
        await (await request("/api/documents", { headers: { cookie } })).json(),
        [],
      );
      await post("/api/admin/publish", {});
      const rows = await (
        await request("/api/documents", { headers: { cookie } })
      ).json();
      id = rows[0].id;
      const download = await request(`/api/documents/${id}/download/1`, {
        headers: { cookie },
      });
      assert.match(download.headers.get("content-disposition"), /attachment/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    },
  );
  await t.test(
    "sessions and originals survive a complete runtime restart",
    async () => {
      await mf.dispose();
      mf = createCloud({ persistence, admin, reader }).mf;
      assert.equal(
        (await request("/api/documents", { headers: { cookie } })).status,
        200,
      );
      const file = await request(`/api/documents/${id}/download/1`, {
        headers: { cookie },
      });
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    },
  );
  await t.test(
    "a missed scheduled publication catches up once and does not duplicate history",
    async () => {
      await post("/api/admin/import", {
        documents: [
          {
            sourceKey: "notes.md",
            filename: "notes.md",
            content: "# Travail\nObservation à vérifier.",
          },
        ],
      });
      const storage = await mf.unsafeGetDurableObjectStorage(
        "lettre-maria",
        "MariaArchive",
        { name: "lettre-maria" },
      );
      await storage.exec(
        "UPDATE settings SET value='2020-01-01' WHERE key='lastDailyDate'",
      );
      const ns = await mf.getDurableObjectNamespace("ARCHIVE");
      const stub = ns.get(ns.idFromName("lettre-maria"));
      const publication = await stub.publishDue();
      assert.equal(publication.date, dueDate(new Date()));
      assert.equal(await stub.publishDue(), null);
      const rows = await (
        await request("/api/publications", { headers: { cookie } })
      ).json();
      assert.equal(rows.length, 2);
    },
  );
  await t.test(
    "exports preserve all exact originals, and logout revokes the durable session",
    async () => {
      const archive = await (
        await request("/api/export", { headers: { cookie } })
      ).json();
      assert.equal(archive.documents.length, 2);
      assert.deepEqual(
        Buffer.from(
          archive.documents.find((d) => d.filename === "atlas.pdf").dataBase64,
          "base64",
        ),
        bytes,
      );
      const feed = await request("/feed.xml", { headers: { cookie } });
      assert.equal(feed.status, 410);
      assert.equal(await feed.text(), "");
      await request("/api/session", { method: "DELETE", headers: { cookie } });
      assert.equal(
        (await request("/api/documents", { headers: { cookie } })).status,
        401,
      );
    },
  );
});

test("Cloudflare JSON exports preserve legacy BLOB originals returned as ArrayBuffer by SQLite", async (t) => {
  const { mf, admin, reader } = createCloud();
  t.after(() => mf.dispose());
  const bytes = Uint8Array.from([0, 255, 42, 13, 10, 128, 3]);
  const request = (route, options = {}) =>
    mf.dispatchFetch("http://localhost" + route, {
      redirect: "manual",
      ...options,
    });
  const headers = {
    authorization: `Bearer ${admin}`,
    "content-type": "application/json",
  };
  const imported = await request("/api/admin/import", {
    method: "POST",
    headers,
    body: JSON.stringify({
      documents: [
        {
          sourceKey: "legacy.bin",
          filename: "legacy.bin",
          dataBase64: Buffer.from(bytes).toString("base64"),
        },
      ],
    }),
  });
  assert.equal(imported.status, 200);
  assert.equal(
    (
      await request("/api/admin/publish", {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    200,
  );
  const storage = await mf.unsafeGetDurableObjectStorage(
    "lettre-maria",
    "MariaArchive",
    { name: "lettre-maria" },
  );
  const id = (await storage.exec("SELECT id FROM revisions LIMIT 1"))[0].id;
  await storage.exec(
    "UPDATE revisions SET blob=? WHERE id=?",
    bytes.buffer,
    id,
  );
  await storage.exec("DELETE FROM revision_chunks WHERE revision_id=?", id);
  const login = await request("/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: reader }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await request("/api/export", { headers: { cookie } });
  assert.equal(response.status, 200);
  const output = await response.json();
  assert.equal(output.documents.length, 1);
  assert.deepEqual(
    Buffer.from(output.documents[0].dataBase64, "base64"),
    Buffer.from(bytes),
  );
});
