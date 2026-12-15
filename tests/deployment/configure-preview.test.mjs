import "../helpers/deployment-targets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { configurePreview } from "../../scripts/configure-preview.ts";
import { targets } from "../../scripts/preview-deploy.ts";

const projectId = "prj_fixturePreview";
const environment = {
  ...process.env,
  CAHIER_PREVIEW_VERCEL_PROJECT_ID: projectId,
  VERCEL_PREVIEW_TOKEN: "fixture-preview-only",
  VERCEL_TOKEN: "fixture-production-must-not-be-used",
};
function fixture(overrides = {}, ready = true) {
  const project = {
    id: projectId,
    accountId: targets.team,
    ssoProtection: { deploymentType: "prod_deployment_urls_and_all_previews" },
    protectionBypass: { "fixture-secret": { scope: "automation-bypass" } },
    gitProviderOptions: {
      requireVerifiedCommits: true,
      disableRepositoryDispatchEvents: true,
    },
    ...overrides,
  };
  const calls = [];
  const request = async (url, init) => {
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(url.searchParams.get("teamId"), targets.team);
    assert.equal(
      init.headers.Authorization,
      `Bearer ${environment.VERCEL_PREVIEW_TOKEN}`,
    );
    assert.equal(init.redirect, "error");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, method: init.method, body });
    if (url.pathname === "/v6/deployments") {
      assert.equal(init.method, "GET");
      assert.equal(url.searchParams.get("projectId"), projectId);
      return Response.json({
        deployments: ready
          ? [
              {
                uid: "dpl_fixture",
                projectId,
                target: "production",
                state: "READY",
              },
            ]
          : [],
      });
    }
    assert.ok(url.pathname.startsWith(`/v9/projects/${projectId}`));
    if (url.pathname.endsWith("/link")) {
      assert.equal(init.method, "POST");
      assert.deepEqual(body, { type: "github", repo: targets.repo });
      project.link = { type: "github", repoId: targets.repoId };
    } else if (init.method === "PATCH") Object.assign(project, body);
    else assert.equal(init.method, "GET");
    return Response.json(project);
  };
  return { project, request, calls };
}

test("preview setup rejects production IDs and never falls back to the production token", async () => {
  let calls = 0;
  const request = async () => {
    calls++;
    throw new Error("must not call API");
  };
  for (const id of [undefined, "../../production", targets.project])
    await assert.rejects(
      configurePreview(
        { ...environment, CAHIER_PREVIEW_VERCEL_PROJECT_ID: id },
        request,
      ),
    );
  await assert.rejects(
    configurePreview(
      { ...environment, VERCEL_PREVIEW_TOKEN: undefined },
      request,
    ),
    /VERCEL_PREVIEW_TOKEN/,
  );
  assert.equal(calls, 0);
});

test("preview setup refuses wrong resources, missing protection and missing bootstrap before mutations", async () => {
  for (const overrides of [
    { id: targets.project },
    { accountId: "team_other" },
    { link: { type: "github", repoId: 123 } },
    { link: { type: "gitlab", repoId: targets.repoId } },
    { ssoProtection: null },
    { protectionBypass: {} },
  ]) {
    const f = fixture(overrides);
    await assert.rejects(configurePreview(environment, f.request));
    assert.ok(f.calls.every((c) => c.method === "GET"));
  }
  const f = fixture({}, false);
  await assert.rejects(
    configurePreview(environment, f.request),
    /page statique/,
  );
  assert.ok(f.calls.every((c) => c.method === "GET"));
});

test("preview setup links only the dedicated project, preserves protections, and is repeatable", async () => {
  const f = fixture();
  const protection = structuredClone(f.project.protectionBypass);
  await configurePreview(environment, f.request);
  assert.equal(f.project.gitProviderOptions.requireVerifiedCommits, true);
  assert.equal(
    f.project.gitProviderOptions.disableRepositoryDispatchEvents,
    true,
  );
  assert.deepEqual(f.project.protectionBypass, protection);
  assert.deepEqual(
    f.calls.filter((c) => c.method !== "GET").map((c) => c.method),
    ["PATCH", "POST"],
  );
  f.calls.length = 0;
  await configurePreview(environment, f.request);
  await configurePreview(environment, f.request, true);
  assert.ok(f.calls.every((c) => c.method === "GET"));
});

test("read-only check reports missing setup and API diagnostics never expose response bodies", async () => {
  const f = fixture();
  await assert.rejects(
    configurePreview(environment, f.request, true),
    /Réglage d’aperçu/,
  );
  assert.ok(f.calls.every((c) => c.method === "GET"));
  await assert.rejects(
    configurePreview(environment, async () =>
      Response.json({ error: "fixture-secret-do-not-print" }, { status: 403 }),
    ),
    (error) =>
      error.message.includes("403") &&
      !error.message.includes("fixture-secret"),
  );
});

test("an ignored settings update stops before linking GitHub", async () => {
  const f = fixture();
  let linkCalls = 0;
  const request = async (url, init) => {
    if (init.method === "PATCH") return Response.json(f.project);
    if (url.pathname.endsWith("/link")) linkCalls++;
    return f.request(url, init);
  };
  await assert.rejects(
    configurePreview(environment, request),
    /Réglage d’aperçu/,
  );
  assert.equal(linkCalls, 0);
});
