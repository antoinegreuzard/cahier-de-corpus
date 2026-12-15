import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { verifyPromotion } from "../../scripts/promotion.ts";

const expected = {
  origin: "https://cahier-tested.vercel.app",
  projectId: "prj_cahier",
  commit: "reviewed-commit",
};
const deployment = {
  id: "dpl_cahier",
  url: "cahier-tested.vercel.app",
  projectId: expected.projectId,
  target: "production",
  readyState: "READY",
  meta: { githubCommitSha: expected.commit },
};
test("promote only the ready production build from the reviewed project and commit", () => {
  assert.doesNotThrow(() => verifyPromotion(deployment, expected));
  for (const change of [
    { projectId: "prj_unrelated" },
    { target: "preview" },
    { readyState: "ERROR" },
    { meta: { githubCommitSha: "unreviewed-commit" } },
    { url: "other.vercel.app" },
  ])
    assert.throws(() =>
      verifyPromotion({ ...deployment, ...change }, expected),
    );
});

test("promotion requests rollbackInfo to confirm the deployment through the team API", () => {
  const bootstrap = `
    import assert from "node:assert/strict";
    const deployment = ${JSON.stringify(deployment)};
    let request = 0;
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      assert.equal(url.origin, "https://api.vercel.com");
      assert.equal(url.searchParams.get("teamId"), "team_cahier");
      assert.equal(options.headers.Authorization, "Bearer test-token");
      request++;
      if (request === 1) {
        assert.equal(options.method, "GET");
        assert.equal(url.pathname, "/v13/deployments/cahier-tested.vercel.app");
        return Response.json(deployment);
      }
      if (request === 2) {
        assert.equal(options.method, "POST");
        assert.equal(url.pathname, "/v10/projects/prj_cahier/promote/dpl_cahier");
        return new Response(null, { status: 200 });
      }
      assert.equal(request, 3);
      assert.equal(options.method, "GET");
      assert.equal(url.pathname, "/v9/projects/prj_cahier");
      // Vercel omits lastAliasRequest unless this option is explicitly set.
      assert.equal(url.searchParams.get("rollbackInfo"), "true");
      return Response.json({
        lastAliasRequest: { toDeploymentId: deployment.id, jobStatus: "succeeded" },
      });
    };
    await import(${JSON.stringify(new URL("../../scripts/promote.ts", import.meta.url).href)});
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", bootstrap],
    {
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        DEPLOYMENT_URL: expected.origin,
        VERCEL_PROJECT_ID: expected.projectId,
        VERCEL_ORG_ID: "team_cahier",
        VERCEL_TOKEN: "test-token",
        GITHUB_SHA: expected.commit,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Version vérifiée promue : dpl_cahier/);
});
