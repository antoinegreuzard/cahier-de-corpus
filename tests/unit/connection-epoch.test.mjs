import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connectionEpoch } from "../../worker/connection-epoch.ts";

const env = {
  CAHIER_ADMIN_TOKEN: "a".repeat(32),
  CAHIER_VIEWER_TOKEN: "b".repeat(32),
};

test("OAuth capability epoch invalidates grants from the additive corpus scope", () => {
  const legacyEpoch = createHash("sha256")
    .update(`${env.CAHIER_ADMIN_TOKEN}:${env.CAHIER_VIEWER_TOKEN}`)
    .digest("hex");
  const currentEpoch = createHash("sha256")
    .update("oauth-connection:2\0")
    .update(env.CAHIER_ADMIN_TOKEN)
    .update("\0")
    .update(env.CAHIER_VIEWER_TOKEN)
    .digest("hex");

  assert.notEqual(connectionEpoch(env), legacyEpoch);
  assert.equal(connectionEpoch(env), currentEpoch);
  assert.notEqual(
    connectionEpoch({ ...env, CAHIER_VIEWER_TOKEN: "c".repeat(32) }),
    currentEpoch,
  );
});

test("OAuth epoch follows the administrator account settings", () => {
  const accounts = {
    ...env,
    OAUTH_ADMIN_EMAIL: "premier@example.test",
    GITHUB_CLIENT_ID: "github-client",
    GITHUB_CLIENT_SECRET: "github-secret",
  };
  const epoch = connectionEpoch(accounts);
  assert.equal(
    connectionEpoch({
      ...accounts,
      OAUTH_ADMIN_EMAIL: " Premier@Example.test",
    }),
    epoch,
  );
  for (const change of [
    { OAUTH_ADMIN_EMAIL: "second@example.test" },
    { GITHUB_CLIENT_SECRET: "other-secret" },
    { GOOGLE_CLIENT_ID: "google", GOOGLE_CLIENT_SECRET: "secret" },
    { GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined },
  ])
    assert.notEqual(connectionEpoch({ ...accounts, ...change }), epoch);
  // Without a provider, the address alone opens no account.
  assert.equal(
    connectionEpoch({ ...env, OAUTH_ADMIN_EMAIL: "premier@example.test" }),
    connectionEpoch(env),
  );
});
