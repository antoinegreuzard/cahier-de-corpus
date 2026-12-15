import test from "node:test";
import assert from "node:assert/strict";
import { telemetryEvent, telemetryUrl } from "../../shared/telemetry.ts";
const origin = "https://cahier.example.test";
test("telemetry allowlists coarse routes and removes all documentary identifiers and search criteria", () => {
  for (const path of [
    "/corpus?path=private/report.md&snapshot=secret#section",
    "/documents?folder=private&q=secret",
    "/documents/secret-id?version=2#section",
  ]) {
    const event = telemetryEvent(
      {
        type: "vital",
        url: origin + path,
        route: "/documents/secret-id",
      },
      origin,
    );
    assert.ok(event);
    assert.ok(
      !JSON.stringify(event).match(
        /private|secret|version|snapshot|section|\?/,
      ),
    );
    assert.equal(event.route, new URL(event.url).pathname);
  }
  assert.deepEqual(
    telemetryEvent({ type: "pageview", url: origin + "/" }, origin),
    { type: "pageview", url: origin + "/" },
  );
  for (const path of [
    "/administration",
    "/api/auth/google/callback?code=secret",
    "/unknown",
    "/?auth_error=failed",
  ])
    assert.equal(telemetryUrl(origin + path, origin), null);
  for (const url of [
    "bad",
    "https://example.vercel.app/documents",
    "https://user:pass@cahier.example.test/",
  ])
    assert.equal(telemetryEvent({ type: "pageview", url }, origin), null);
});
