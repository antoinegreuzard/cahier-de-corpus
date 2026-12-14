import test from "node:test";
import assert from "node:assert/strict";
import { oauthState } from "../../server/oauth-state.ts";
import { loginLimit } from "../../server/login-limit.ts";

test("sealed OAuth states keep the PKCE verifier confidential, authenticate every byte and survive reconstruction", () => {
  const secret = "fixture-state-key-".repeat(4);
  const value = {
    provider: "google",
    verifier: "v".repeat(43),
    nonce: "n".repeat(43),
    binding: "b".repeat(64),
    expires: Date.now() + 600000,
  };
  const seal = oauthState(secret),
    first = seal.seal(value),
    second = seal.seal(value);
  assert.notEqual(first, second);
  assert.ok(first.length < 1024);
  assert.ok(!first.includes(value.verifier) && !first.includes(secret));
  assert.deepEqual(oauthState(secret).open(first), value);
  assert.throws(() => oauthState("different-key").open(first));
  const bytes = Buffer.from(first.slice(3), "base64url");
  bytes[20] ^= 1;
  for (const invalid of [
    "",
    "v1.a",
    "v1." + "a".repeat(1100),
    "v1." + "A".repeat(40),
    "v1." + bytes.toString("base64url"),
    first + "=",
  ])
    assert.throws(() => seal.open(invalid));
  assert.throws(() => seal.seal({ ...value, provider: "untrusted" }));
});

test("failed key attempts are isolated, expire and use a bounded set of client buckets", () => {
  const allow = loginLimit(),
    now = 100000;
  for (let i = 0; i < 10; i++) assert.equal(allow("client-a", now), true);
  assert.equal(allow("client-a", now), false);
  assert.equal(allow("client-b", now), true);
  assert.equal(allow("client-a", now + 60000), true);
  for (let i = 0; i < 10; i++) allow("old-client", now + 60000);
  assert.equal(allow("old-client", now + 60000), false);
  for (let i = 0; i < 1025; i++)
    assert.equal(allow("network-" + i, now + 60000), true);
  assert.equal(allow("old-client", now + 60000), true);
});
