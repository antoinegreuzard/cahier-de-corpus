import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import {
  signBotIdProof,
  BOTID_PROOF_HEADER,
} from "../../shared/botid-proof.ts";

async function fixture(t, secret) {
  const store = openStore();
  const token = randomBytes(32).toString("hex");
  const viewerToken = randomBytes(32).toString("hex");
  const app = createApp({
    store,
    token,
    viewerToken,
    secureCookies: true,
    botId: { required: true, secret },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const request = (path, options) =>
    fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const post = (path, key, proof) =>
    request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(proof ? { [BOTID_PROOF_HEADER]: proof } : {}),
      },
      body: JSON.stringify({ token: key }),
    });
  return { token, viewerToken, request, post };
}

test("mandatory BotID protects both backend session routes, including trailing slashes", async (t) => {
  const secret = randomBytes(32).toString("hex");
  const { token, viewerToken, request, post } = await fixture(t, secret);
  for (const path of ["/api/session", "/api/admin/session"]) {
    for (const suffix of ["", "/"]) {
      const proof = signBotIdProof(secret, path, token);
      for (const invalid of [
        undefined,
        "forged",
        signBotIdProof(secret, path, token, Date.now() - 60_000),
        signBotIdProof(secret, path, "another"),
      ]) {
        const res = await post(path + suffix, token, invalid);
        assert.equal(res.status, 403);
        assert.equal(res.headers.has("set-cookie"), false);
      }
      const res = await post(path + suffix, token, proof);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("set-cookie"), /HttpOnly/);
      assert.match(res.headers.get("set-cookie"), /Secure/);
      const cookie = res.headers.get("set-cookie").split(";")[0];
      assert.equal(
        (await (await request("/api/access", { headers: { cookie } })).json())
          .role,
        "admin",
      );
      assert.equal(
        (
          await request("/api/session", {
            method: "DELETE",
            headers: { cookie },
          })
        ).status,
        200,
      );
    }
  }
  const login = await post(
    "/api/session",
    viewerToken,
    signBotIdProof(secret, "/api/session", viewerToken),
  );
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await (await request("/api/access", { headers: { cookie } })).json()).role,
    "reader",
  );
  assert.equal(
    (
      await post(
        "/api/admin/session",
        token,
        signBotIdProof(secret, "/api/session", token),
      )
    ).status,
    403,
  );
  for (let i = 0; i < 11; i++) {
    const invalidKey = "wrong-key";
    const res = await post(
      "/api/session",
      invalidKey,
      signBotIdProof(secret, "/api/session", invalidKey),
    );
    assert.equal(res.status, i < 10 ? 401 : 429);
  }
  assert.equal((await request("/api/health")).status, 200);
});

test("required protection with missing secret refuses login without disabling other endpoints", async (t) => {
  const { token, request, post } = await fixture(t);
  assert.equal((await post("/api/session", token)).status, 503);
  assert.equal((await request("/api/access")).status, 200);
});
