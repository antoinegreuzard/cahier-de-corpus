import assert from "node:assert/strict";
import { test } from "node:test";
import { corpusR2WorkflowRun } from "../../worker/corpus-r2-oidc.ts";

const now = Date.parse("2026-12-14T10:30:00Z");
const seconds = now / 1000;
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
  event_name: "workflow_dispatch",
  iat: seconds,
  nbf: seconds - 600,
  exp: seconds + 300,
  run_id: "1234567",
  run_attempt: "2",
};
const env = {
  CORPUS_R2_GITHUB_REPOSITORY: claims.repository,
  CORPUS_R2_GITHUB_REPOSITORY_ID: claims.repository_id,
  CORPUS_R2_GITHUB_OWNER_ID: claims.repository_owner_id,
};
const header = { alg: "RS256", typ: "JWT", kid: "fixture-key" };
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
const key = {
  ...(await crypto.subtle.exportKey("jwk", publicKey)),
  kid: header.kid,
  use: "sig",
};
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

async function token(payload = claims, metadata = header) {
  const signed = `${encode(metadata)}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    Buffer.from(signed),
  );
  return `${signed}.${Buffer.from(signature).toString("base64url")}`;
}

const request = (jwt) =>
  new Request("https://example.test/api/corpus-r2-copy", {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}` },
  });
const fetchKeys = async () => Response.json({ keys: [key] });

test("GitHub migration OIDC enforces the pinned JWKS and returns the signed run identity", async () => {
  const requests = [];
  const fetchOfficial = async (url, options) => {
    requests.push({ url, redirect: options.redirect });
    return fetchKeys();
  };
  for (const event_name of ["workflow_dispatch", "schedule"]) {
    const jwt = await token({ ...claims, event_name });
    assert.equal(
      await corpusR2WorkflowRun(request(jwt), env, fetchOfficial, now),
      "1234567:2",
    );
  }
  assert.deepEqual(requests, [
    {
      url: "https://token.actions.githubusercontent.com/.well-known/jwks",
      redirect: "manual",
    },
    {
      url: "https://token.actions.githubusercontent.com/.well-known/jwks",
      redirect: "manual",
    },
  ]);
});

test("GitHub migration OIDC rejects signed tokens outside the deployment identity and time window", async () => {
  let fetches = 0;
  const fetchStub = async () => {
    fetches++;
    return fetchKeys();
  };
  for (const [claim, value] of Object.entries({
    iss: "https://other.example.test",
    aud: "other-workflow",
    sub: "repo:fixture-org/cahier-de-corpus:environment:production",
    repository: "fixture-org/other",
    repository_id: "987655",
    repository_owner_id: "123457",
    ref: "refs/heads/topic",
    workflow_ref:
      "fixture-org/cahier-de-corpus/.github/workflows/ci.yml@refs/heads/main",
    environment: "preview",
    event_name: "pull_request_target",
    iat: seconds + 60,
    nbf: seconds + 60,
    exp: seconds - 1,
    run_id: "not-a-run-id",
    run_attempt: "0",
  })) {
    assert.equal(
      await corpusR2WorkflowRun(
        request(await token({ ...claims, [claim]: value })),
        env,
        fetchStub,
        now,
      ),
      null,
      claim,
    );
  }
  assert.equal(fetches, 0);
});

test("GitHub migration OIDC rejects invalid signatures, malformed tokens and key failures", async () => {
  const valid = await token();
  const [protectedHeader, payload, encodedSignature] = valid.split(".");
  const signature = Buffer.from(encodedSignature, "base64url");
  signature[0] ^= 1;

  for (const jwt of [
    `${protectedHeader}.${payload}.${signature.toString("base64url")}`,
    await token(claims, { ...header, alg: "HS256" }),
    await token(claims, { ...header, crit: ["application-policy"] }),
    await token(claims, { ...header, kid: "unknown" }),
    "not-a-jwt",
  ]) {
    assert.equal(
      await corpusR2WorkflowRun(request(jwt), env, fetchKeys, now),
      null,
    );
  }
  assert.equal(
    await corpusR2WorkflowRun(
      request(valid),
      env,
      async () => new Response(null, { status: 503 }),
      now,
    ),
    null,
  );
  assert.equal(
    await corpusR2WorkflowRun(
      request(valid),
      env,
      async () => Response.redirect("https://other.example.test/keys"),
      now,
    ),
    null,
  );
});

test("migration identity must be configured before looking up signing keys", async () => {
  const valid = await token();
  let requests = 0;
  const keys = async () => {
    requests++;
    return fetchKeys();
  };
  assert.equal(await corpusR2WorkflowRun(request(valid), {}, keys, now), null);
  assert.equal(requests, 0);
});
