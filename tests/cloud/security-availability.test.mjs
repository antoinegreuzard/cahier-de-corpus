import test from "node:test";
import assert from "node:assert/strict";
import { createCloud, inspectArchive } from "../helpers/cloud.mjs";

test("Cloudflare isolates failed key attempts without trusting spoofed internal headers; anonymous OAuth starts allocate no shared capacity", async (t) => {
  let external = 0;
  const { mf, admin, reader } = createCloud({
    oauth: {
      PUBLIC_APP_ORIGIN: "https://fixture.invalid",
      OAUTH_ADMIN_EMAIL: "owner@example.invalid",
      GITHUB_CLIENT_ID: "fixture-github",
      GITHUB_CLIENT_SECRET: "fixture-secret",
      GOOGLE_CLIENT_ID: "fixture-google",
      GOOGLE_CLIENT_SECRET: "fixture-secret",
    },
    outboundService: async () => {
      external++;
      throw Error("External request forbidden");
    },
  });
  t.after(() => mf.dispose());
  const login = (token, headers = {}) =>
    mf.dispatchFetch("http://localhost/api/session", {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "192.0.2.1",
        ...headers,
      },
      body: JSON.stringify({ token }),
    });
  for (let i = 0; i < 10; i++)
    assert.equal(
      (
        await login("incorrect", {
          "x-cahier-client-address": "fake-" + i,
          "x-forwarded-for": "198.51.100." + i,
        })
      ).status,
      401,
    );
  assert.equal(
    (await login("incorrect", { "x-cahier-client-address": "new-fake" }))
      .status,
    429,
  );
  assert.equal(
    (await login("incorrect", { "cf-connecting-ip": "192.0.2.2" })).status,
    401,
  );
  assert.equal((await login(admin)).status, 200);
  const session = await login(reader);
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie").split(";")[0];
  const start = (provider, headers = {}) =>
    mf.dispatchFetch(`http://localhost/api/auth/${provider}/start`, {
      redirect: "manual",
      headers: { "cf-connecting-ip": "192.0.2.1", ...headers },
    });
  for (let i = 0; i < 40; i++)
    assert.equal((await start("github")).status, 302);
  const returned = (headers = {}) =>
    mf.dispatchFetch("http://localhost/api/auth/github/callback", {
      redirect: "manual",
      headers: { "cf-connecting-ip": "192.0.2.1", ...headers },
    });
  for (let i = 0; i < 12; i++) assert.equal((await returned()).status, 302);
  const limited = await returned({
    "x-cahier-client-address": "untrusted",
    "x-forwarded-for": "198.51.100.1",
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(
    (await returned({ "cf-connecting-ip": "192.0.2.2" })).status,
    302,
  );
  const storage = await inspectArchive(mf);
  assert.equal(
    (await storage.exec("SELECT count(*) n FROM oauth_states"))[0].n,
    0,
  );
  assert.equal(
    (await storage.exec("SELECT count(*) n FROM oauth_consumed_states"))[0].n,
    0,
  );
  assert.equal(
    (
      await mf.dispatchFetch("http://localhost/api/access", {
        headers: { cookie },
      })
    ).status,
    200,
  );
  assert.equal(external, 0);
});
