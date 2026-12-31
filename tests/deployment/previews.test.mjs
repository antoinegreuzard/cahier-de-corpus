import "../helpers/deployment-targets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  targets,
  previewProject,
  validatePR,
  availablePreview,
  workerUpload,
  workerArtifact,
  createPreview,
  deletePreview,
} from "../../scripts/preview-deploy.ts";
import { configureVercel } from "../../scripts/configure-vercel.ts";
import { backendOrigin } from "../../shared/backend.ts";
import { previewOrigin } from "../../shared/preview.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";
const previewId = "prj_fixturePreviewOnly";
const pr = {
  number: 42,
  state: "open",
  head: {
    sha: "a".repeat(40),
    ref: "test/preview",
    repo: { id: targets.repoId },
  },
};
const origin = "https://cahier-de-corpus-abc-fixture-team.vercel.app";
const keys = {
  admin: "test-admin-".repeat(6),
  reader: "test-reader-".repeat(6),
};
test("preview configuration fails closed and rejects forks, unsafe origins and the fourth active namespace", async () => {
  validatePR(pr);
  assert.throws(() =>
    validatePR({ ...pr, head: { ...pr.head, repo: { id: 1 } } }),
  );
  assert.throws(() => validatePR({ ...pr, number: -1 }));
  assert.throws(() => validatePR({ ...pr, state: "closed" }));
  for (const url of [
    undefined,
    "https://cahier-de-corpus.cahier-fixture.workers.dev",
    "https://attacker.workers.dev",
  ])
    assert.throws(() => backendOrigin(url, false, "preview"));
  assert.equal(
    backendOrigin(
      "https://cahier-de-corpus-pr-42.cahier-fixture.workers.dev",
      false,
      "preview",
    ),
    "https://cahier-de-corpus-pr-42.cahier-fixture.workers.dev",
  );
  assert.equal(
    availablePreview(
      [
        "cahier-de-corpus",
        "cahier-de-corpus-pr-1",
        "cahier-de-corpus-pr-2",
        "cahier-de-corpus-pr-3",
      ],
      42,
    ),
    false,
  );
  assert.equal(
    availablePreview(
      [
        "cahier-de-corpus-pr-1",
        "cahier-de-corpus-pr-2",
        "cahier-de-corpus-pr-3",
      ],
      2,
    ),
    true,
  );
  assert.equal(
    availablePreview(
      [
        "cahier-de-corpus-pr-1",
        "cahier-de-corpus-pr-1",
        "cahier-de-corpus-pr-2",
      ],
      3,
    ),
    true,
  );
  assert.throws(() =>
    workerUpload(Buffer.from("test"), "https://attacker.vercel.app", keys),
  );
  const metadata = JSON.parse(
    await workerUpload(Buffer.from("test"), origin, keys)
      .get("metadata")
      .text(),
  );
  assert.deepEqual(metadata.exports, {
    CahierArchive: { type: "durable-object", storage: "sqlite" },
  });
  assert.ok(
    !metadata.bindings.some((b) => b.type === "kv_namespace" || b.script_name),
  );
  assert.equal(
    metadata.bindings.find((b) => b.name === "APP_ENV").text,
    "preview",
  );
});
test("a named installation can use a dedicated Vercel Preview hostname", async () => {
  const project = "archives-privees";
  const customOrigin = `https://${project}-abc-fixture-team.vercel.app`;
  assert.equal(
    previewOrigin(customOrigin, "fixture-team", project),
    customOrigin,
  );
  assert.throws(() => previewOrigin(customOrigin, "another-team", project));
  assert.throws(() => previewOrigin(customOrigin, "fixture-team"));
  const upload = workerUpload(
    Buffer.from("fixture"),
    customOrigin,
    keys,
    undefined,
    project,
  );
  const metadata = JSON.parse(await upload.get("metadata").text());
  assert.equal(
    metadata.bindings.find(
      (b) => b.name === "CAHIER_PREVIEW_VERCEL_PROJECT_SLUG",
    ).text,
    project,
  );
});
test("artifact download accepts only the digest-verified single Worker module without executing it", async () => {
  const code = Buffer.from("throw new Error('must never execute in CI')");
  const archive = zipEntries([["index.js", code.toString("base64")]]);
  const hash = (b) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
  assert.deepEqual(await workerArtifact(archive, hash(archive)), code);
  await assert.rejects(workerArtifact(archive, "sha256:" + "0".repeat(64)));
  const wrong = zipEntries([["evil.sh", code.toString("base64")]]);
  await assert.rejects(workerArtifact(wrong, hash(wrong)), /inattendu/);
});
test("preview deployment pins the tested Git commit, stores test keys only in Preview, and never touches production bindings", async () => {
  const calls = [];
  const vercel = async (path, method = "GET", body) => {
    calls.push({ path, method, body });
    if (path === `/v9/projects/${previewId}`)
      return {
        id: previewId,
        name: "cahier-de-corpus-preview",
        accountId: targets.team,
        link: { type: "github", repoId: targets.repoId },
      };
    if (path.includes("/env")) {
      if (method === "GET") return { envs: [] };
      assert.equal(body.type, "encrypted");
      assert.deepEqual(body.target, ["preview"]);
      assert.equal(body.gitBranch, pr.head.ref);
      return {};
    }
    assert.equal(method, "POST");
    assert.equal(body.target, undefined);
    assert.equal(body.gitSource.sha, pr.head.sha);
    assert.equal(body.gitSource.ref, pr.head.ref);
    assert.ok(body.env.CAHIER_BACKEND_URL.includes("-pr-42."));
    return {
      id: "dpl_test",
      projectId: previewId,
      readyState: "READY",
      target: null,
      url: new URL(origin).hostname,
      meta: body.meta,
    };
  };
  const cf = async (path, method, body) => {
    assert.ok(path.startsWith("/workers/scripts/cahier-de-corpus-pr-42"));
    calls.push({ path, method });
    if (body instanceof FormData) {
      const metadata = JSON.parse(await body.get("metadata").text());
      assert.equal(
        metadata.bindings.find((b) => b.name === "PUBLIC_APP_ORIGIN").text,
        origin,
      );
    }
    if (path.endsWith("/schedules")) assert.deepEqual(body, []);
    return {};
  };
  const result = await createPreview(
    vercel,
    cf,
    pr,
    Buffer.from("test module"),
    undefined,
    undefined,
    previewId,
  );
  assert.equal(result.origin, origin);
  assert.equal(calls.filter((c) => c.path === "/v13/deployments").length, 1);
  assert.ok(
    !calls.some(
      (c) =>
        /promote|alias|domain/.test(c.path) && !c.path.endsWith("/subdomain"),
    ),
  );
});
test("preview deletion removes its namespace before its Worker and cannot delete production or foreign bindings", async () => {
  const calls = [];
  const cf = async (path, method = "GET", body) => {
    calls.push({ path, method });
    if (method === "GET")
      return {
        bindings: [
          { name: "APP_ENV", type: "plain_text", text: "preview" },
          {
            type: "durable_object_namespace",
            name: "ARCHIVE",
            class_name: "CahierArchive",
          },
        ],
      };
    if (method === "PUT") {
      const metadata = JSON.parse(await body.get("metadata").text());
      assert.deepEqual(metadata.exports, {
        CahierArchive: { type: "durable-object", state: "deleted" },
      });
      assert.deepEqual(metadata.bindings, [
        { type: "plain_text", name: "APP_ENV", text: "preview" },
      ]);
    }
    return {};
  };
  const vercel = async (path, method = "GET") => {
    calls.push({ path, method });
    return { envs: [] };
  };
  await deletePreview(
    cf,
    vercel,
    42,
    [
      {
        uid: "dpl_preview",
        meta: {
          cahierPreviewPr: "42",
          cahierPreviewWorker: "cahier-de-corpus-pr-42",
        },
      },
      { uid: "dpl_prod" },
    ],
    true,
    previewId,
  );
  assert.ok(
    calls.findIndex((c) => c.method === "PUT") <
      calls.findIndex((c) => c.method === "DELETE"),
  );
  assert.ok(!calls.some((c) => c.path.includes("dpl_prod")));
  await assert.rejects(
    deletePreview(
      async () => ({
        bindings: [{ name: "APP_ENV", type: "plain_text", text: "production" }],
      }),
      vercel,
      42,
      [],
      true,
      previewId,
    ),
  );
});
test("cleanup also removes test keys when a failed preview never created a Worker", async () => {
  const calls = [];
  await deletePreview(
    async () => {
      throw new Error("No Worker exists");
    },
    async (path, method = "GET") => {
      calls.push({ path, method });
      return {
        envs: [
          {
            id: "test-key",
            key: "CAHIER_PREVIEW_PR_42_ADMIN_KEY",
            target: ["preview"],
          },
          {
            id: "other-key",
            key: "CAHIER_PREVIEW_PR_43_ADMIN_KEY",
            target: ["preview"],
          },
        ],
      };
    },
    42,
    [],
    false,
    previewId,
  );
  assert.deepEqual(
    calls.filter((c) => c.method === "DELETE"),
    [
      {
        path: `/v9/projects/${previewId}/env/test-key`,
        method: "DELETE",
      },
    ],
  );
});
test("basic telemetry activation is restricted to the verified Hobby project and never calls billing APIs", async () => {
  for (const accountId of ["team_other", targets.team]) {
    const methods = [];
    let settings = {};
    const request = async (url, init) => {
      assert.equal(url.origin, "https://api.vercel.com");
      assert.equal(init.redirect, "error");
      methods.push(init.method);
      assert.ok(!/billing|subscription|teams/.test(url.pathname));
      if (init.method === "GET")
        return Response.json({ id: targets.project, accountId, ...settings });
      if (init.method === "POST") {
        assert.equal(url.pathname, "/web/insights/toggle");
        assert.deepEqual(JSON.parse(init.body), { value: true });
        return Response.json({ value: true });
      }
      settings = JSON.parse(init.body);
      return Response.json(settings);
    };
    if (accountId !== targets.team) {
      await assert.rejects(configureVercel("test", request));
      assert.deepEqual(methods, ["GET"]);
    } else await configureVercel("test", request);
  }
});
test("public workflows perform checks without deploy permissions, credentials or uploaded artifacts", async () => {
  const folder = ".github/workflows";
  const names = (await readdir(folder)).sort();
  assert.deepEqual(names, ["ci.yml", "deepsec.yml"]);
  for (const name of names) {
    const workflow = await readFile(`${folder}/${name}`, "utf8");
    assert.match(workflow, /permissions:\n {2}contents: read/);
    assert.match(workflow, /persist-credentials: false/);
    assert.doesNotMatch(
      workflow,
      /secrets\.|id-token:|deployments:|pull_request_target|workflow_run|upload-artifact/,
    );
  }
});

test("the required check needs both the dependency audit and the code checks", async () => {
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  const jobs = Object.fromEntries(
    workflow
      .split(/^jobs:\n/m)[1]
      .split(/^(?= {2}[a-z]+:\n)/m)
      .filter((job) => /^ {2}[a-z]+:\n/.test(job))
      .map((job) => [job.match(/[a-z]+/)[0], job]),
  );
  assert.deepEqual(Object.keys(jobs), ["dependances", "verifications", "test"]);
  assert.match(jobs.dependances, /run: npm run audit:security\n/);
  assert.match(jobs.verifications, /run: npm run verify:code\n/);
  assert.match(jobs.verifications, /run: npm run test:portable-matrix\n/);
  assert.doesNotMatch(jobs.verifications, /needs:/);
  assert.doesNotMatch(workflow, /continue-on-error/);
  assert.match(jobs.test, /if: \$\{\{ always\(\) \}\}/);
  assert.match(jobs.test, /needs: \[dependances, verifications\]/);
  const script = jobs.test.match(/run: \|\n([\s\S]+)$/)[1];
  const results = ["success", "failure", "cancelled", "skipped"];
  for (const DEPENDANCES of results)
    for (const VERIFICATIONS of results) {
      const { status } = spawnSync("bash", ["-e", "-c", script], {
        env: { PATH: process.env.PATH, DEPENDANCES, VERIFICATIONS },
      });
      assert.equal(
        status === 0,
        DEPENDANCES === "success" && VERIFICATIONS === "success",
        `${DEPENDANCES}/${VERIFICATIONS}`,
      );
    }
  const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
  assert.equal(scripts.verify, "npm run audit:security && npm run verify:code");
});

test("preview isolation refuses production before any API call and requires dedicated configuration", async () => {
  assert.throws(() => previewProject({}, targets.project), /Configurer/);
  assert.throws(
    () =>
      previewProject(
        { CAHIER_PREVIEW_VERCEL_PROJECT_ID: targets.project },
        targets.project,
      ),
    /production/,
  );
  assert.throws(
    () =>
      previewProject({
        CAHIER_PREVIEW_VERCEL_PROJECT_ID: "https://example.invalid",
      }),
    /Configurer/,
  );
  assert.equal(
    previewProject(
      { CAHIER_PREVIEW_VERCEL_PROJECT_ID: previewId },
      targets.project,
    ),
    previewId,
  );
  let calls = 0;
  const api = async () => {
    calls++;
    throw Error("must not call production");
  };
  await assert.rejects(
    createPreview(
      api,
      api,
      pr,
      Buffer.from("fixture"),
      undefined,
      undefined,
      targets.project,
    ),
    /production/,
  );
  await assert.rejects(
    deletePreview(api, api, 42, [], true, targets.project),
    /production/,
  );
  assert.equal(calls, 0);
});

test("a preview that cannot be deployed is reported as a failure", () => {
  const { origin: api } = new URL("https://api.github.com");
  const answers = {
    [`/v9/projects/${previewId}`]: { id: previewId, accountId: targets.team },
    [`/v10/projects/${previewId}/env`]: { envs: [] },
    "/v6/deployments": { deployments: [] },
    [`/client/v4/accounts/${targets.account}/workers/scripts`]: {
      success: true,
      result: [],
    },
    [`/repos/${targets.repo}/pulls`]: [pr],
    [`/repos/${targets.repo}/actions/workflows/ci.yml/runs`]: {
      workflow_runs: [
        {
          id: 7,
          head_sha: pr.head.sha,
          head_repository: { id: targets.repoId },
          path: ".github/workflows/ci.yml",
          conclusion: "success",
        },
      ],
    },
    [`/repos/${targets.repo}/actions/runs/7/artifacts`]: { artifacts: [] },
  };
  const mock = `const answers = ${JSON.stringify(answers)};
    globalThis.fetch = async (url) => {
      const { pathname } = new URL(url, ${JSON.stringify(api)});
      if (!(pathname in answers)) throw new Error("Requête inattendue : " + pathname);
      return Response.json(answers[pathname]);
    };`;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(mock)}`,
      "scripts/reconcile-previews.ts",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        CAHIER_PREVIEW_VERCEL_PROJECT_ID: previewId,
        CAHIER_PREVIEW_CLOUDFLARE_API_TOKEN: "fictif",
        GH_TOKEN: "fictif",
        VERCEL_TOKEN: "fictif",
      },
    },
  );
  assert.match(result.stderr, /PR 42 non déployée.*preview-worker/);
  assert.equal(result.status, 1);
});
