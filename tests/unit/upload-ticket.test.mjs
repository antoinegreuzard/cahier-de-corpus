import test from "node:test";
import assert from "node:assert/strict";
import {
  createUploadTicket,
  readUploadTicket,
} from "../../worker/upload-ticket.ts";

const env = {
  CAHIER_ADMIN_TOKEN: "a".repeat(32),
  CAHIER_VIEWER_TOKEN: "b".repeat(32),
};

test("upload tickets expire and are revoked by a key rotation", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const { token, expiresAt } = createUploadTicket(env, "user", "run", now);
  const header = `Bearer ${token}`;
  assert.equal(expiresAt, "2026-12-25T13:00:00.000Z");
  assert.equal(readUploadTicket(env, header, now)?.runId, "run");
  assert.equal(readUploadTicket(env, header, Date.parse(expiresAt)), null);
  assert.equal(
    readUploadTicket(
      { ...env, CAHIER_VIEWER_TOKEN: "c".repeat(32) },
      header,
      now,
    ),
    null,
  );
  assert.equal(readUploadTicket(env, null, now), null);
});
