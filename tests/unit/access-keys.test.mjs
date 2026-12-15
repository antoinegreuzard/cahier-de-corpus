import assert from "node:assert/strict";
import test from "node:test";
import { configuredAccessKeys } from "../../shared/access-keys.ts";

test("portable access keys use the generic names with a fallback for existing installations", () => {
  const legacy = {
    MARIA_ADMIN_TOKEN: "old-admin",
    MARIA_VIEWER_TOKEN: "old-reader",
  };
  assert.deepEqual(configuredAccessKeys(legacy), {
    adminToken: "old-admin",
    readerToken: "old-reader",
  });
  assert.deepEqual(
    configuredAccessKeys({
      ...legacy,
      CAHIER_ADMIN_TOKEN: "new-admin",
      CAHIER_VIEWER_TOKEN: "",
    }),
    { adminToken: "new-admin", readerToken: "old-reader" },
  );
});
