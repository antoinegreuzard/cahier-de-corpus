import "../helpers/deployment-targets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { configureVercel } from "../../scripts/configure-vercel.ts";
import { targets } from "../../scripts/preview-deploy.ts";

test("disable duplicate GitHub deployments and the summary, retaining commit statuses and other Git settings", async () => {
  for (const previous of [
    undefined,
    {
      createDeployments: "enabled",
      disableRepositoryDispatchEvents: true,
      requireVerifiedCommits: true,
      gitCommitStatus: true,
      consolidatedGitCommitStatus: { enabled: true, propagateFailures: false },
    },
  ]) {
    let project = {
      id: targets.project,
      accountId: targets.team,
      gitProviderOptions: previous,
    };
    const calls = [];
    await configureVercel("test", async (url, init) => {
      assert.equal(url.origin, "https://api.vercel.com");
      assert.equal(url.searchParams.get("teamId"), targets.team);
      assert.equal(init.redirect, "error");
      calls.push(init.method);
      if (init.method === "POST") {
        assert.equal(url.pathname, "/web/insights/toggle");
        return Response.json({ value: true });
      }
      assert.equal(url.pathname, `/v9/projects/${targets.project}`);
      if (init.method === "PATCH") {
        const body = JSON.parse(init.body);
        // No app delivery, protection, paid feature or Git-link settings changed.
        assert.deepEqual(Object.keys(body).sort(), [
          "buildCommand",
          "framework",
          "gitProviderOptions",
          "installCommand",
          "nodeVersion",
          "outputDirectory",
        ]);
        project = { ...project, ...body };
      }
      return Response.json(project);
    });
    assert.deepEqual(calls, ["GET", "PATCH", "GET", "POST"]);
    assert.deepEqual(project.gitProviderOptions, {
      ...previous,
      createDeployments: "disabled",
      gitCommitStatus: true,
      consolidatedGitCommitStatus: {
        enabled: false,
        propagateFailures:
          previous?.consolidatedGitCommitStatus.propagateFailures ?? true,
      },
    });
  }
});

test("an ignored patch, disabled deployment statuses, identity drift or altered Git options stops configuration", async () => {
  const original = {
    id: targets.project,
    accountId: targets.team,
    gitProviderOptions: {
      requireVerifiedCommits: true,
      gitCommitStatus: true,
      consolidatedGitCommitStatus: { enabled: true, propagateFailures: true },
    },
  };
  for (const corrupt of [
    () => original,
    (p) => ({ ...p, id: "prj_other" }),
    (p) => ({ ...p, accountId: "team_other" }),
    (p) => ({
      ...p,
      gitProviderOptions: {
        ...p.gitProviderOptions,
        createDeployments: "enabled",
      },
    }),
    (p) => ({
      ...p,
      gitProviderOptions: { ...p.gitProviderOptions, gitCommitStatus: false },
    }),
    (p) => ({
      ...p,
      gitProviderOptions: {
        ...p.gitProviderOptions,
        requireVerifiedCommits: false,
      },
    }),
  ]) {
    let updated;
    const methods = [];
    await assert.rejects(
      configureVercel("test", async (url, init) => {
        methods.push(init.method);
        if (init.method === "PATCH")
          updated = { ...original, ...JSON.parse(init.body) };
        return Response.json(updated ? corrupt(updated) : original);
      }),
    );
    assert.deepEqual(methods, ["GET", "PATCH", "GET"]);
  }
});
