import test from "node:test";
import assert from "node:assert/strict";
import { protectedGet } from "../../scripts/protected-smoke.ts";

const options = {
  origin: "https://fixture.vercel.app",
  projectId: "prj_fixture",
  teamId: "team_fixture",
  token: "account-secret-test-only",
};

function fixture(overrides = {}) {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    assert.equal(init.redirect, "error");
    assert.ok(!init.method || init.method === "GET");
    if (url.origin === "https://api.vercel.com") {
      assert.equal(init.headers.Authorization, `Bearer ${options.token}`);
      assert.equal(url.searchParams.get("teamId"), options.teamId);
      if (url.pathname.startsWith("/v9/projects/"))
        return Response.json({
          id: options.projectId,
          accountId: options.teamId,
          protectionBypass: {
            "share-link-must-not-be-used": { scope: "shareable-link" },
            "automation-test-only": { scope: "automation-bypass" },
          },
          ...overrides.project,
        });
      if (overrides.alias && url.pathname.startsWith("/v13/"))
        return new Response("", { status: 404 });
      return Response.json({
        projectId: options.projectId,
        ownerId: options.teamId,
        ...overrides.destination,
      });
    }
    assert.equal(url.origin, options.origin);
    assert.deepEqual(init.headers, {
      "x-vercel-protection-bypass": "automation-test-only",
    });
    // Platform authentication must not hide the application's own 401.
    return new Response("application authentication required", { status: 401 });
  };
  return { calls, request };
}

test("protected checks reuse scoped automation access without leaking account credentials or changing protection", async () => {
  for (const alias of [false, true]) {
    const { calls, request } = fixture({ alias });
    const get = await protectedGet(options, request);
    assert.equal((await get("/api/documents")).status, 401);
    const count = calls.length;
    await assert.rejects(get("https://example.invalid/steal"), /hors origine/);
    await assert.rejects(get("//example.invalid/steal"), /hors origine/);
    assert.equal(calls.length, count);
  }
});

test("missing credentials or mismatched project/team prevent any deployment request", async () => {
  for (const overrides of [
    { destination: { projectId: "prj_other" } },
    { destination: { ownerId: "team_other" } },
    { project: { accountId: "team_other" } },
    { project: { protectionBypass: {} } },
  ]) {
    const { calls, request } = fixture(overrides);
    await assert.rejects(protectedGet(options, request));
    assert.ok(calls.every((c) => c.url.origin === "https://api.vercel.com"));
  }
  await assert.rejects(
    protectedGet({ ...options, token: "" }, () => {
      throw new Error("must not call the network");
    }),
    /Jeton/,
  );
  await assert.rejects(
    protectedGet(
      options,
      async () => new Response("private details", { status: 403 }),
    ),
    /indisponible \(403\)/,
  );
});
