import test from "node:test";
import assert from "node:assert/strict";
import { createCloud } from "../helpers/cloud.mjs";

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
          "x-maria-client-address": "fake-" + i,
          "x-forwarded-for": "198.51.100." + i,
        })
      ).status,
      401,
    );
  assert.equal(
    (await login("incorrect", { "x-maria-client-address": "new-fake" })).status,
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
  for (let i = 0; i < 150; i++)
    assert.equal(
      (
        await mf.dispatchFetch("http://localhost/api/auth/github/start", {
          redirect: "manual",
        })
      ).status,
      302,
    );
  assert.equal(
    (
      await mf.dispatchFetch("http://localhost/api/auth/google/start", {
        redirect: "manual",
      })
    ).status,
    302,
  );
  const storage = await mf.unsafeGetDurableObjectStorage(
    "lettre-maria",
    "MariaArchive",
    { name: "lettre-maria" },
  );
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
