import assert from "node:assert/strict";
import { test } from "node:test";
import { createCloud } from "../helpers/cloud.mjs";

test("the Worker authenticates the R2 scheduler and refuses a redirected JWKS", async (t) => {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ["sign", "verify"],
  );
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: "fixture-key" };
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "cahier-de-corpus-r2-copy",
    sub: "repo:fixture-org@123456/cahier-de-corpus@987654:environment:production",
    repository: "fixture-org/cahier-de-corpus",
    repository_id: "987654",
    repository_owner_id: "123456",
    ref: "refs/heads/main",
    workflow_ref:
      "fixture-org/cahier-de-corpus/.github/workflows/corpus-r2-migration.yml@refs/heads/main",
    environment: "production",
    event_name: "schedule",
    iat: now,
    nbf: now - 600,
    exp: now + 300,
    run_id: "12345",
    run_attempt: "1",
  };
  const payload = `${encode(header)}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    Buffer.from(payload),
  );
  const token = `${payload}.${Buffer.from(signature).toString("base64url")}`;
  const key = {
    ...(await crypto.subtle.exportKey("jwk", publicKey)),
    kid: header.kid,
    use: "sig",
  };
  const requested = [];
  const { mf } = createCloud({
    oauth: {
      APP_ENV: "production",
      CORPUS_R2_GITHUB_REPOSITORY: claims.repository,
      CORPUS_R2_GITHUB_REPOSITORY_ID: claims.repository_id,
      CORPUS_R2_GITHUB_OWNER_ID: claims.repository_owner_id,
    },
    outboundService: async (request) => {
      requested.push(request.url);
      if (requested.length === 1)
        return Response.redirect("https://fixture.invalid/jwks", 302);
      return Response.json({ keys: [key] });
    },
  });
  t.after(() => mf.dispose());

  const batch = (index = "1") =>
    mf.dispatchFetch("http://localhost/api/ops/corpus-r2-batch", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-cahier-r2-batch": index },
    });
  assert.equal((await batch()).status, 401);
  const response = await batch();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "paused",
    copied: 0,
    bytes: 0,
    reason: "CORPUS_R2_MIGRATION_NOT_READY",
  });
  assert.equal((await batch("13")).status, 400);
  assert.deepEqual(requested, Array(2).fill(`${claims.iss}/.well-known/jwks`));
});
