import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createCloud } from "../helpers/cloud.mjs";
import { keyLogin } from "../../lib/key-login.ts";
import { BOTID_PROOF_HEADER } from "../../shared/botid-proof.ts";

test("Vercel relay contract to real Worker: valid browser proof, direct bypass denial, logout", async (t) => {
  const secret = randomBytes(32).toString("hex");
  const { mf, reader, admin } = createCloud({
    oauth: {
      CAHIER_BOTID_REQUIRED: "true",
      CAHIER_BOTID_SECRET: secret,
    },
  });
  t.after(() => mf.dispose());
  for (const key of [reader, admin]) {
    const body = JSON.stringify({ token: key });
    const direct = await mf.dispatchFetch("http://localhost/api/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [BOTID_PROOF_HEADER]: "forged",
        "x-is-human": "true",
      },
      body,
    });
    assert.equal(direct.status, 403);
    assert.equal(direct.headers.has("set-cookie"), false);
    const response = await keyLogin(
      new Request("https://cahier.example.test/auth/key", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          origin: "https://cahier.example.test",
        },
      }),
      "/api/session",
      { enabled: true, secret, backend: "https://test.workers.dev" },
      async () => ({ isBot: false, isHuman: true }),
      (url, init) => mf.dispatchFetch("http://localhost" + url.pathname, init),
    );
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const access = await mf.dispatchFetch("http://localhost/api/access", {
      headers: { cookie },
    });
    assert.equal(
      (await access.json()).role,
      key === admin ? "admin" : "reader",
    );
    assert.equal(
      (
        await mf.dispatchFetch("http://localhost/api/session", {
          method: "DELETE",
          headers: { cookie },
        })
      ).status,
      200,
    );
  }
});
