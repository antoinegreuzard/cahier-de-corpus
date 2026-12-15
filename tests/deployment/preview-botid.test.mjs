import "../helpers/deployment-targets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  createPreview,
  deletePreview,
  targets,
} from "../../scripts/preview-deploy.ts";
import { verifyPreview } from "../../scripts/preview-smoke.ts";

const projectId = "prj_botidFixture";
const pr = {
  number: 42,
  state: "open",
  head: {
    sha: "a".repeat(40),
    ref: "test/botid",
    repo: { id: targets.repoId },
  },
};
const origin = "https://cahier-de-corpus-fixture-fixture-team.vercel.app";
const backend = "https://cahier-de-corpus-pr-42.cahier-fixture.workers.dev";
function fixture() {
  const state = {
    project: {
      id: projectId,
      accountId: targets.team,
      name: "preview",
      link: { type: "github", repoId: targets.repoId },
      oidcTokenConfig: { enabled: true },
    },
    envs: [
      {
        id: "flag",
        key: "CAHIER_BOTID_ENABLED",
        type: "plain",
        value: "true",
        target: ["preview"],
        gitBranch: pr.head.ref,
      },
      {
        id: "secret",
        key: "CAHIER_BOTID_SECRET",
        type: "sensitive",
        target: ["preview"],
        gitBranch: pr.head.ref,
      },
    ],
    bindings: [
      { name: "APP_ENV", type: "plain_text", text: "preview" },
      {
        name: "ARCHIVE",
        type: "durable_object_namespace",
        class_name: "CahierArchive",
      },
      { name: "CAHIER_BOTID_REQUIRED", type: "plain_text", text: "true" },
      { name: "CAHIER_BOTID_SECRET", type: "secret_text" },
    ],
    calls: [],
    uploads: [],
    deployments: [],
  };
  Object.defineProperty(state.envs[1], "value", {
    get() {
      throw Error("Must not read sensitive values");
    },
  });
  const vercel = async (path, method = "GET", body) => {
    state.calls.push({ service: "vercel", path, method, body });
    if (path === `/v9/projects/${projectId}`) return state.project;
    if (path.includes("/env?")) return { envs: state.envs };
    if (path === `/v10/projects/${projectId}/env` && method === "POST")
      return {};
    if (path === "/v13/deployments") {
      const deployment = {
        id: `dpl_fixture${state.deployments.length}`,
        projectId,
        target: null,
        readyState: "READY",
        url: `cahier-de-corpus-fixture${state.deployments.length}-fixture-team.vercel.app`,
        meta: body.meta,
      };
      state.deployments.push(deployment);
      return deployment;
    }
    const deployment = state.deployments.find(
      (d) => path === `/v13/deployments/${d.id}`,
    );
    if (deployment) return deployment;
    throw Error(`Unexpected Vercel API: ${path}`);
  };
  const cf = async (path, method = "GET", body) => {
    state.calls.push({ service: "cf", path, method });
    assert.ok(path.startsWith("/workers/scripts/cahier-de-corpus-pr-42"));
    if (path.endsWith("/settings")) return { bindings: state.bindings };
    if (body instanceof FormData) {
      const metadata = JSON.parse(await body.get("metadata").text());
      state.uploads.push(metadata);
      // Model the API's inheritance semantics: the secret stays server-side.
      state.bindings = metadata.bindings.map((b) =>
        b.type === "inherit" ? { name: b.name, type: "secret_text" } : b,
      );
    }
    return {};
  };
  const deploy = (existingId) =>
    createPreview(
      vercel,
      cf,
      pr,
      Buffer.from("fixture module"),
      undefined,
      existingId,
      projectId,
      true,
    );
  return { state, vercel, cf, deploy };
}

test("two successive deployments preserve the BotID secret, both flags and the new exact origin without reading a secret", async () => {
  const { state, deploy } = fixture();
  for (let i = 0; i < 2; i++) {
    const result = await deploy();
    assert.equal(result.botIdEnabled, true);
    const upload = state.uploads[i];
    assert.deepEqual(
      upload.bindings.find((b) => b.name === "CAHIER_BOTID_SECRET"),
      { name: "CAHIER_BOTID_SECRET", type: "inherit" },
    );
    assert.equal(
      upload.bindings.find((b) => b.name === "CAHIER_BOTID_REQUIRED").text,
      "true",
    );
    assert.equal(
      upload.bindings.find((b) => b.name === "PUBLIC_APP_ORIGIN").text,
      result.origin,
    );
    assert.ok(
      !upload.bindings.some((b) => b.type === "kv_namespace" || b.script_name),
    );
  }
  for (const call of state.calls.filter((c) => c.path === "/v13/deployments")) {
    assert.deepEqual(call.body.env, {
      CAHIER_BACKEND_URL: backend,
      CAHIER_BOTID_ENABLED: "true",
    });
    assert.deepEqual(call.body.build.env, call.body.env);
    assert.equal(call.body.meta.cahierPreviewBotId, "true");
    assert.ok(!JSON.stringify(call.body).includes("CAHIER_BOTID_SECRET"));
  }
  assert.ok(
    !state.calls.some(
      (c) => c.path.includes("decrypt") || c.path.endsWith("/secret"),
    ),
  );
});

test("resuming a build with a stale BotID flag rebuilds it; a matching build is reused", async () => {
  const { state, deploy } = fixture();
  const first = await deploy();
  await deploy(first.id);
  assert.equal(state.deployments.length, 1);
  delete state.deployments[0].meta.cahierPreviewBotId;
  await deploy(first.id);
  assert.equal(state.deployments.length, 2);
});

test("a disabled Preview preserves a provisioned secret without activating BotID", async () => {
  const { state, deploy } = fixture();
  state.envs[0].value = "false";
  state.bindings[2].text = "false";
  assert.equal((await deploy()).botIdEnabled, false);
  assert.equal(
    state.uploads[0].bindings.find((b) => b.name === "CAHIER_BOTID_REQUIRED")
      .text,
    "false",
  );
  assert.equal(
    state.uploads[0].bindings.find((b) => b.name === "CAHIER_BOTID_SECRET")
      .type,
    "inherit",
  );
});

test("incomplete, shared or inconsistent BotID settings fail before any mutation", async () => {
  const changes = [
    (s) => {
      s.envs[0].value = "false";
    },
    (s) => {
      s.envs.shift();
    },
    (s) => {
      s.envs[0].value = "invalid";
    },
    (s) => {
      s.envs[0].type = "encrypted";
    },
    (s) => {
      s.envs[0].gitBranch = null;
    },
    (s) => {
      s.envs[0].target.push("production");
    },
    (s) => {
      s.envs[0].customEnvironmentIds = ["env_other"];
    },
    (s) => {
      s.envs.push({ ...s.envs[0] });
    },
    (s) => {
      s.envs.pop();
    },
    (s) => {
      s.envs[1].type = "encrypted";
    },
    (s) => {
      s.envs[1].gitBranch = "other/pr";
    },
    (s) => {
      s.project.oidcTokenConfig.enabled = false;
    },
    (s) => {
      s.bindings[0].text = "production";
    },
    (s) => {
      s.bindings[1].script_name = "cahier-de-corpus";
    },
    (s) => {
      s.bindings[2].text = "invalid";
    },
    (s) => {
      s.bindings[2].type = "secret_text";
    },
    (s) => {
      s.bindings.pop();
    },
    (s) => {
      s.bindings[3].type = "plain_text";
    },
  ];
  for (const change of changes) {
    const { state, deploy } = fixture();
    change(state);
    await assert.rejects(deploy());
    assert.ok(state.calls.every((c) => c.method === "GET"));
  }
});

test("enabling BotID without an existing provisioned Worker fails before a build", async () => {
  const { state, vercel, cf } = fixture();
  await assert.rejects(
    createPreview(
      vercel,
      cf,
      pr,
      Buffer.from("fixture"),
      undefined,
      undefined,
      projectId,
      false,
    ),
    /secret BotID du Worker/,
  );
  assert.ok(state.calls.every((c) => c.method === "GET"));
});

test("configuration drift during a build prevents the Worker upload", async () => {
  const { state, vercel, cf } = fixture();
  const changing = async (...args) => {
    const result = await vercel(...args);
    if (args[0] === "/v13/deployments") state.bindings.pop();
    return result;
  };
  await assert.rejects(
    createPreview(
      changing,
      cf,
      pr,
      Buffer.from("fixture"),
      undefined,
      undefined,
      projectId,
      true,
    ),
    /secret BotID du Worker/,
  );
  assert.equal(state.uploads.length, 0);
});

test("cleanup removes only the closed branch's Preview BotID settings, including a failed deployment", async () => {
  for (const branch of [pr.head.ref, undefined]) {
    const removed = [];
    const envs = [
      ...[
        "CAHIER_BOTID_ENABLED",
        "CAHIER_BOTID_SECRET",
        "CAHIER_BACKEND_URL",
      ].map((key) => ({
        id: key,
        key,
        gitBranch: pr.head.ref,
        target: ["preview"],
      })),
      {
        id: "other",
        key: "CAHIER_BOTID_SECRET",
        gitBranch: "other/pr",
        target: ["preview"],
      },
      {
        id: "prod",
        key: "CAHIER_BOTID_SECRET",
        gitBranch: pr.head.ref,
        target: ["preview", "production"],
      },
      { id: "shared", key: "CAHIER_BOTID_SECRET", target: ["preview"] },
      {
        id: "custom",
        key: "CAHIER_BOTID_SECRET",
        gitBranch: pr.head.ref,
        target: ["preview"],
        customEnvironmentIds: ["env_other"],
      },
    ];
    await deletePreview(
      () => {
        throw Error("No Worker");
      },
      async (path, method) => {
        if (method === "DELETE") removed.push(path.split("/").pop());
        return { envs };
      },
      pr.number,
      [],
      false,
      projectId,
      branch,
    );
    assert.deepEqual(
      removed,
      branch
        ? ["CAHIER_BOTID_ENABLED", "CAHIER_BOTID_SECRET", "CAHIER_BACKEND_URL"]
        : [],
    );
  }
});

test("smoke tests use BotID login routes and detect any direct-Worker bypass", async () => {
  for (const enabled of [false, true]) {
    const calls = [];
    const keys = { reader: "reader-test-key", admin: "admin-test-key" };
    const bytes = Buffer.alloc(5 * 1024 * 1024);
    bytes.write("%PDF-1.4");
    let broken = false;
    const request = async (input, init = {}) => {
      const url = new URL(input);
      const path = url.pathname;
      calls.push({ url, ...init });
      if (url.origin === backend)
        assert.equal(init.headers["x-vercel-protection-bypass"], undefined);
      if (init.method === "DELETE") return Response.json({ ok: true });
      if (path === "/api/admin/import")
        return new Response(null, { status: 403 });
      if (init.method === "POST") {
        if (enabled && path.startsWith("/api/"))
          return new Response(null, { status: broken ? 200 : 403 });
        const role =
          JSON.parse(init.body).token === keys.admin ? "admin" : "reader";
        return Response.json(
          { ok: true },
          {
            headers: {
              "set-cookie": `session=${role}; Secure; HttpOnly; SameSite=Strict`,
            },
          },
        );
      }
      if (path === "/api/export") return new Response(null, { status: 401 });
      if (path === "/api/corpus/file") return new Response(bytes);
      const cookie = init.headers.cookie || "";
      if (path === "/api/access")
        return Response.json(
          cookie
            ? { allowed: true, role: cookie.split("=")[1] }
            : { allowed: false, providers: [] },
        );
      if (path === "/api/admin/status")
        return new Response(null, {
          status: cookie === "session=admin" ? 200 : 401,
        });
      return new Response(cookie ? "Bienvenue" : "Préproduction", {
        headers: { "cache-control": "no-store" },
      });
    };
    await verifyPreview(
      origin,
      backend,
      keys,
      "fixture-bypass",
      request,
      enabled,
    );
    const loginPaths = calls
      .filter(
        (c) =>
          c.method === "POST" &&
          !c.url.pathname.startsWith("/api/admin/import"),
      )
      .map((c) => c.url.pathname);
    assert.deepEqual(
      loginPaths,
      enabled
        ? [
            "/auth/key",
            "/api/session",
            "/api/session",
            "/auth/admin-key",
            "/api/admin/session",
            "/api/admin/session",
          ]
        : ["/api/session", "/api/session"],
    );
    if (enabled) {
      broken = true;
      await assert.rejects(
        verifyPreview(
          origin,
          backend,
          keys,
          "fixture-bypass",
          request,
          enabled,
        ),
        /exiger la preuve/,
      );
      assert.equal(calls.at(-1).method, "DELETE");
    }
  }
});
