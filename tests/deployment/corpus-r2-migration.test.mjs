import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "../../scripts/corpus-r2-migration.mjs";

const now = Date.parse("2026-12-14T13:00:00Z");
const env = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CAHIER_BACKEND_URL: "https://fixture.workers.dev",
  CORPUS_R2_BUCKET: "fixture-private-corpus",
  CLOUDFLARE_API_TOKEN: "fixture-account-token",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.actions.githubusercontent.com",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-request-token",
  CORPUS_R2_PAID_UNTIL: "2027-01-14T00:00:00Z",
};
const activeSubscription = {
  rate_plan: { id: "workers_paid" },
  state: "Paid",
  current_period_end: "2027-01-01T00:00:00Z",
};

function fixture({
  subscriptions = [activeSubscription],
  rowsWritten = 55_000,
  r2Requests = () => 1_000,
  copy = () => ({ status: "copied", copied: 25, bytes: 100 }),
} = {}) {
  const calls = [];
  let preflights = 0;
  const request = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/subscriptions")) {
      calls.push("billing");
      return Response.json({ success: true, result: subscriptions });
    }
    if (url.pathname === "/client/v4/graphql") {
      calls.push("analytics");
      preflights++;
      return Response.json({
        data: {
          viewer: {
            accounts: [
              {
                accountTag: JSON.parse(init.body).variables.accountId,
                totals: [{ sum: { rowsRead: 2_000_000, rowsWritten } }],
                latest: [
                  {
                    dimensions: { datetimeMinute: "2026-12-14T12:59:00Z" },
                    sum: { rowsRead: 1_000, rowsWritten: 100 },
                  },
                ],
                operations: [{ sum: { requests: r2Requests(preflights) } }],
                storage: [
                  {
                    dimensions: { bucketName: env.CORPUS_R2_BUCKET },
                    max: { payloadSize: 600_000_000, metadataSize: 10_000 },
                  },
                ],
              },
            ],
          },
        },
      });
    }
    if (url.hostname.endsWith(".actions.githubusercontent.com")) {
      calls.push("oidc");
      assert.equal(
        url.searchParams.get("audience"),
        "cahier-de-corpus-r2-copy",
      );
      return Response.json({ value: "header.payload.signature" });
    }
    assert.equal(url.pathname, "/api/ops/corpus-r2-batch");
    const index = Number(init.headers["x-cahier-r2-batch"]);
    calls.push(index);
    assert.equal(index, preflights);
    assert.equal(init.body, undefined);
    const result = copy(index);
    return result instanceof Response ? result : Response.json(result);
  };
  return { calls, request };
}

test("Paid migration verifies the account once and checks both quotas before each of twelve indexed lots", async () => {
  const { calls, request } = fixture();
  const result = await migrate({ env, request, clock: () => now });
  assert.equal(result.profile, "paid");
  assert.equal(result.status, "copied");
  assert.equal(result.copied, 300);
  assert.equal(result.bytes, 1_200);
  assert.equal(result.batchesWithCopies, 12);
  assert.deepEqual(calls, [
    "billing",
    ...Array.from({ length: 12 }, (_, i) => [
      "analytics",
      "oidc",
      i + 1,
    ]).flat(),
  ]);
});

test("absent or ambiguous Paid eligibility uses the Free thresholds and at most one lot", async () => {
  const unconfirmed = fixture({
    subscriptions: [activeSubscription, activeSubscription],
  });
  const blocked = await migrate({
    env,
    request: unconfirmed.request,
    clock: () => now,
  });
  assert.equal(blocked.profile, "free");
  assert.equal(blocked.profileReason, "SQLITE_PAID_SUBSCRIPTION_UNVERIFIED");
  assert.equal(blocked.reason, "SQLITE_QUOTA_NEAR_LIMIT");
  assert.deepEqual(unconfirmed.calls, ["billing", "analytics"]);

  const fallback = fixture({ rowsWritten: 20_000 });
  const copied = await migrate({
    env: { ...env, CORPUS_R2_PAID_UNTIL: "2026-12-14T12:00:00Z" },
    request: fallback.request,
    clock: () => now,
  });
  assert.equal(copied.profile, "free");
  assert.equal(copied.copied, 25);
  assert.deepEqual(fallback.calls, ["analytics", "oidc", 1]);
});

test("a later account R2 pause stops the wave and preserves the earlier receipt", async () => {
  const { calls, request } = fixture({
    r2Requests: (preflights) => (preflights === 1 ? 2_000 : 900_000),
  });
  const result = await migrate({ env, request, clock: () => now });
  assert.equal(result.status, "paused");
  assert.equal(result.reason, "R2_ACCOUNT_NEAR_LIMIT");
  assert.equal(result.copied, 25);
  assert.equal(result.bytes, 100);
  assert.deepEqual(calls, ["billing", "analytics", "oidc", 1, "analytics"]);
});

test("a partial final lot retains its receipt and ends only on authoritative exhaustion", async () => {
  const { calls, request } = fixture({
    copy: (index) =>
      index === 1
        ? { status: "copied", copied: 25, bytes: 100 }
        : { status: "exhausted", copied: 2, bytes: 21, verified: 8_100 },
  });
  const result = await migrate({ env, request, clock: () => now });
  assert.equal(result.status, "exhausted");
  assert.equal(result.copied, 27);
  assert.equal(result.bytes, 121);
  assert.equal(result.verified, 8_100);
  assert.deepEqual(calls, [
    "billing",
    "analytics",
    "oidc",
    1,
    "analytics",
    "oidc",
    2,
  ]);
});

test("a later transport failure returns the earlier committed counts", async () => {
  const { request } = fixture({
    copy: (index) =>
      index === 1
        ? { status: "copied", copied: 25, bytes: 100 }
        : new Response(null, { status: 503 }),
  });
  const result = await migrate({ env, request, clock: () => now });
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "WORKER_BATCH_HTTP_503");
  assert.equal(result.copied, 25);
  assert.equal(result.bytes, 100);
});

test("published download verification proceeds under fresh preflights and holds history for cutover", async () => {
  const { calls, request } = fixture({
    copy: (index) =>
      index === 1
        ? {
            status: "verifying-published",
            copied: 0,
            bytes: 0,
            verified: 105,
            downloads: 80,
          }
        : {
            status: "published-ready",
            copied: 0,
            bytes: 0,
            verified: 105,
            downloads: 105,
          },
  });
  const result = await migrate({ env, request, clock: () => now });
  assert.equal(result.status, "published-ready");
  assert.equal(result.downloads, 105);
  assert.deepEqual(calls, [
    "billing",
    "analytics",
    "oidc",
    1,
    "analytics",
    "oidc",
    2,
  ]);
});
