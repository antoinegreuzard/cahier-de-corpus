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
