import test from "node:test";
import assert from "node:assert/strict";
import { createCloud } from "../helpers/cloud.mjs";

test("two previews isolate sessions/data, disable OAuth/Work/alarms, seed large originals and reject foreign origins", async (t) => {
  const clouds = [
    createCloud({
      probe: true,
      oauth: {
        APP_ENV: "preview",
        PUBLIC_APP_ORIGIN:
          "https://cahier-de-corpus-pr-41-fixture-team.vercel.app",
      },
    }),
    createCloud({
      probe: true,
      oauth: {
        APP_ENV: "preview",
        PUBLIC_APP_ORIGIN:
          "https://cahier-de-corpus-pr-42-fixture-team.vercel.app",
      },
    }),
  ];
  t.after(() => Promise.all(clouds.map((c) => c.mf.dispose())));
  const request = (c, path, options = {}) =>
    c.mf.dispatchFetch("http://localhost" + path, options);
  for (const c of clouds) {
    const ns = await c.mf.getDurableObjectNamespace("ARCHIVE"),
      stub = ns.get(ns.idFromName("cahier-de-corpus"));
    const access = await (await request(c, "/api/access")).json();
    assert.deepEqual(access.providers, []);
    assert.equal(access.allowed, false);
    assert.equal((await request(c, "/mcp")).status, 404);
    assert.equal((await request(c, "/authorize")).status, 404);
    assert.equal((await request(c, "/api/auth/google/start")).status, 404);
    assert.equal(
      (await stub.corpusOperation("begin", {})).error,
      "WORK_DISABLED_IN_PREVIEW",
    );
    await stub.publishDue();
    assert.equal((await stub.readingDiagnostics()).alarm, null);
    const info = await (
      await request(c, "/api/corpus/file?path=Sources%2Fexemple.pdf", {
        headers: { authorization: `Bearer ${c.admin}` },
      })
    ).json();
    assert.ok(info.bytes > 4.5 * 1024 * 1024);
  }
  const [a, b] = clouds;
  const login = await request(a, "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: a.reader }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await (await request(b, "/api/access", { headers: { cookie } })).json())
      .allowed,
    false,
  );
  const post = (c, origin, documents) =>
    request(c, "/api/admin/import", {
      method: "POST",
      headers: {
        authorization: `Bearer ${c.admin}`,
        "content-type": "application/json",
        origin,
      },
      body: JSON.stringify({ documents }),
    });
  const docs = [
    {
      sourceKey: "isolated.md",
      filename: "isolated.md",
      content: "UNIQUE_PREVIEW_41",
    },
  ];
  assert.equal(
    (
      await post(
        a,
        "https://cahier-de-corpus-pr-42-fixture-team.vercel.app",
        docs,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post(
        a,
        "https://cahier-de-corpus-pr-41-fixture-team.vercel.app",
        docs,
      )
    ).status,
    200,
  );
  await request(a, "/api/admin/publish", {
    method: "POST",
    headers: {
      authorization: `Bearer ${a.admin}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  assert.ok(
    (
      await (
        await request(a, "/api/documents", {
          headers: { authorization: `Bearer ${a.admin}` },
        })
      ).text()
    ).includes("isolated.md"),
  );
  assert.ok(
    !(
      await (
        await request(b, "/api/documents", {
          headers: { authorization: `Bearer ${b.admin}` },
        })
      ).text()
    ).includes("isolated.md"),
  );
  // Each import remains below the HTTP/file limit; cumulative versions hit the 50 MiB cap.
  let stopped = false;
  for (let i = 0; i < 12; i++) {
    const body = Buffer.alloc(4 * 1024 * 1024, i).toString("base64");
    const response = await post(
      a,
      "https://cahier-de-corpus-pr-41-fixture-team.vercel.app",
      [
        {
          sourceKey: `quota-${i}.pdf`,
          filename: `quota-${i}.pdf`,
          dataBase64: body,
        },
      ],
    );
    if (response.status === 400) {
      assert.match((await response.json()).error, /50 Mio/);
      stopped = true;
      break;
    }
    assert.equal(response.status, 200);
  }
  assert.equal(stopped, true);
  const ns = await a.mf.getDurableObjectNamespace("ARCHIVE"),
    stub = ns.get(ns.idFromName("cahier-de-corpus"));
  assert.ok(
    (await stub.readingDiagnostics()).databaseBytes <= 50 * 1024 * 1024,
  );
});
