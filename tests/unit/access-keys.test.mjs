import assert from "node:assert/strict";
import test from "node:test";
import { configuredAccessKeys } from "../../shared/access-keys.ts";

test("portable access keys use the installation variables", () => {
  assert.deepEqual(
    configuredAccessKeys({
      CAHIER_ADMIN_TOKEN: "admin",
      CAHIER_VIEWER_TOKEN: "reader",
    }),
    { adminToken: "admin", readerToken: "reader" },
  );
});
