import test from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { sourceBuildFiles, stageVercel } from "../../scripts/vercel-stage.ts";

test("the reviewed repository commit passes production source validation", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  await sourceBuildFiles(root, commit);
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cahier-static-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "app"));
  await mkdir(join(root, "scripts/eslint"), { recursive: true });
  for (const file of [
    "app/layout.tsx",
    "app/page.tsx",
    "proxy.ts",
    "instrumentation-client.ts",
    "next.config.ts",
    "vercel.json",
    "package-lock.json",
    "scripts/eslint/package.json",
    "scripts/eslint/index.mjs",
  ])
    await writeFile(join(root, file), "fixture");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { next: "16.5.1" } }),
  );
  await writeFile(
    join(root, "app/.private.ts"),
    "fixture secret must never be uploaded",
  );
  const git = (args) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git(["init", "--quiet"]);
  git(["add", "."]);
  git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  ]);
  const commit = git(["rev-parse", "HEAD"]).trim();

  return {
    root,
    projectId: "prj_test",
    teamId: "team_test",
    token: "test-only-secret",
    backend: "https://fixture.workers.dev",
    repoId: "987654",
    commit,
  };
}

test("upload only allowed Git sources of the reviewed commit, build Next.js without assigning domains", async (t) => {
  const options = await fixture(t);
  const files = await sourceBuildFiles(options.root, options.commit);
  assert.deepEqual(
    files.map((f) => f.file),
    [
      "app/layout.tsx",
      "app/page.tsx",
      "instrumentation-client.ts",
      "next.config.ts",
      "package-lock.json",
      "package.json",
      "proxy.ts",
      "scripts/eslint/index.mjs",
      "scripts/eslint/package.json",
      "vercel.json",
    ],
  );
  const digest = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex");
  const calls = [],
    checkpoints = [];
  let polls = 0,
    waits = 0;
  const deployment = {
    id: "dpl_test",
    url: "test.vercel.app",
    projectId: options.projectId,
    target: "production",
    readyState: "BUILDING",
    meta: { githubCommitSha: options.commit, sourceBuildSha256: digest },
  };
  const url = await stageVercel(
    options,
    async (url, init) => {
      assert.equal(url.origin, "https://api.vercel.com");
      assert.equal(url.searchParams.get("teamId"), options.teamId);
      assert.equal(init.headers.Authorization, "Bearer " + options.token);
      assert.equal(init.redirect, "error");
      calls.push({ path: url.pathname, method: init.method });
      if (url.pathname.startsWith("/v9/projects/"))
        return Response.json({
          id: options.projectId,
          name: "cahier-de-corpus",
          accountId: options.teamId,
          link: { type: "github", repoId: Number(options.repoId) },
        });
      if (init.method === "POST") {
        assert.equal(url.searchParams.has("prebuilt"), false);
        const body = JSON.parse(init.body);
        assert.equal(body.autoAssignCustomDomains, false);
        assert.equal(body.projectSettings.framework, "nextjs");
        assert.deepEqual(body.env, { CAHIER_BACKEND_URL: options.backend });
        assert.equal(body.projectSettings.nodeVersion, "24.x");
        assert.equal(body.target, "production");
        assert.equal(body.project, options.projectId);
        assert.equal(body.meta.githubCommitSha, options.commit);
        assert.equal(body.meta.sourceBuildSha256, digest);
        assert.equal(body.files, undefined);
        assert.deepEqual(body.gitSource, {
          type: "github",
          repoId: options.repoId,
          ref: "main",
          sha: options.commit,
        });
        assert.ok(!init.body.includes(options.token));
        return Response.json(deployment);
      }
      polls++;
      return Response.json({ ...deployment, readyState: "READY" });
    },
    async () => {
      waits++;
    },
    (id) => checkpoints.push(id),
  );
  assert.equal(url, "https://test.vercel.app");
  assert.equal(polls, 1);
  assert.equal(waits, 1);
  assert.deepEqual(checkpoints, ["dpl_test"]);
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.equal(
    calls.some((c) => /promote|alias|domain/.test(c.path)),
    false,
  );
});

test("reject invalid credentials and symlinks, exclude untracked secrets and untested edits", async (t) => {
  const options = await fixture(t);
  const offline = async () => {
    throw Error("unexpected network call");
  };
  await assert.rejects(
    stageVercel({ ...options, token: "" }, offline),
    /Jeton/,
  );
  await assert.rejects(stageVercel({ ...options, commit: "unknown" }, offline));
  const original = await sourceBuildFiles(options.root, options.commit);
  await mkdir(join(options.root, ".local"));
  await writeFile(
    join(options.root, ".local/admin-token"),
    "fixture secret never read",
  );
  await writeFile(
    join(options.root, "app/page.tsx"),
    "uncommitted changes must not ship",
  );
  assert.deepEqual(
    await sourceBuildFiles(options.root, options.commit),
    original,
  );
  await mkdir(join(options.root, "public"));
  await symlink("../package.json", join(options.root, "public/favicon.svg"));
  const git = (args) =>
    execFileSync("git", ["-C", options.root, ...args], { encoding: "utf8" });
  git(["add", "."]);
  git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "unsafe fixture",
  ]);
  const commit = git(["rev-parse", "HEAD"]).trim();
  await assert.rejects(
    stageVercel({ ...options, commit }, offline),
    /symbolique/,
  );
});

test("wrong team, failed deployment, mismatched commit and unsafe URL cannot be promoted; uncertain POST is never retried", async (t) => {
  const options = await fixture(t);
  const project = {
    id: options.projectId,
    name: "cahier-de-corpus",
    accountId: options.teamId,
    link: { type: "github", repoId: Number(options.repoId) },
  };
  const deployment = {
    id: "dpl_test",
    url: "test.vercel.app",
    projectId: options.projectId,
    target: "production",
    readyState: "READY",
    meta: { githubCommitSha: options.commit },
  };
  const cases = [
    { project: { ...project, accountId: "team_wrong" }, message: /Compte/ },
    { deployment: { ...deployment, readyState: "ERROR" }, message: /ERROR/ },
    {
      deployment: { ...deployment, meta: { githubCommitSha: "b".repeat(40) } },
      message: /equal/,
    },
    { deployment: { ...deployment, url: "example.invalid" }, message: /URL/ },
    {
      deployment: { ...deployment, url: "test.vercel.app/path" },
      message: /URL/,
    },
    { deployment: { ...deployment, target: "preview" }, message: /equal/ },
    { failure: true, message: /échoué \(500\)/ },
  ];
  for (const scenario of cases) {
    let posts = 0;
    await assert.rejects(
      stageVercel(
        options,
        async (url, init) => {
          if (url.pathname.startsWith("/v9/"))
            return Response.json(scenario.project || project);
          if (init.method === "POST") posts++;
          return scenario.failure
            ? new Response("private upstream details", { status: 500 })
            : Response.json(scenario.deployment || deployment);
        },
        async () => {},
      ),
      scenario.message,
    );
    assert.ok(posts <= 1);
  }
  let posts = 0;
  await assert.rejects(
    stageVercel(
      options,
      async (url, init) => {
        if (url.pathname.startsWith("/v9/")) return Response.json(project);
        if (init.method === "POST") posts++;
        return Response.json({ ...deployment, readyState: "BUILDING" });
      },
      async () => {},
    ),
    /non confirmé/,
  );
  assert.equal(posts, 1);
});
