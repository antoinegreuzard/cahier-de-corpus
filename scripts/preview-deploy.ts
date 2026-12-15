import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import yauzl from "yauzl";
import { PREVIEW_MAX, previewName, previewOrigin } from "../shared/preview.ts";
import { previewBotId, type PreviewBotId } from "./preview-botid.ts";

export function deploymentTargets(environment = process.env) {
  function requireMatch(name: string, pattern: RegExp) {
    const value = environment[name] || "";
    assert.match(value, pattern, `${name} est requis pour cette opération.`);
    return value;
  }
  return {
    get account() {
      return requireMatch(
        "CAHIER_PREVIEW_CLOUDFLARE_ACCOUNT_ID",
        /^[a-f0-9]{32}$/,
      );
    },
    get workersSubdomain() {
      return requireMatch("CAHIER_PREVIEW_WORKERS_SUBDOMAIN", /^[a-z0-9-]+$/);
    },
    get teamSlug() {
      return requireMatch("CAHIER_PREVIEW_VERCEL_TEAM_SLUG", /^[a-z0-9-]+$/);
    },
    get previewProjectSlug() {
      return environment.CAHIER_PREVIEW_VERCEL_PROJECT_SLUG || undefined;
    },
    get project() {
      return requireMatch("VERCEL_PROJECT_ID", /^prj_[A-Za-z0-9]+$/);
    },
    get team() {
      return requireMatch("VERCEL_ORG_ID", /^team_[A-Za-z0-9]+$/);
    },
    get repo() {
      return requireMatch("GITHUB_REPOSITORY", /^[\w-]+\/[\w.-]+$/);
    },
    get repoId() {
      const id = Number(requireMatch("GITHUB_REPOSITORY_ID", /^[1-9]\d*$/));
      assert.ok(Number.isSafeInteger(id), "GITHUB_REPOSITORY_ID invalide.");
      return id;
    },
  };
}

export const targets = deploymentTargets();
export function previewProject(
  environment: NodeJS.ProcessEnv = process.env,
  production?: string,
) {
  const project = environment.CAHIER_PREVIEW_VERCEL_PROJECT_ID;
  assert.ok(
    project && /^prj_[A-Za-z0-9]+$/.test(project),
    "Configurer CAHIER_PREVIEW_VERCEL_PROJECT_ID pour un projet d’aperçu dédié.",
  );
  assert.notEqual(
    project,
    production ?? deploymentTargets(environment).project,
    "Les aperçus ne doivent jamais utiliser le projet de production.",
  );
  return project;
}
export type Api = (
  path: string,
  method?: string,
  body?: unknown,
) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- REST identities are checked before mutations.
export type PreviewPR = {
  number: number;
  state: string;
  head: { sha: string; ref: string; repo: { id: number } | null };
};
export function validatePR(pr: PreviewPR) {
  previewName(String(pr.number));
  assert.equal(pr.state, "open");
  assert.equal(
    pr.head.repo?.id,
    targets.repoId,
    "Les forks ne reçoivent aucun déploiement.",
  );
  assert.match(pr.head.sha, /^[a-f0-9]{40}$/);
  assert.ok(pr.head.ref && pr.head.ref.length < 200);
}
export function availablePreview(names: string[], number: number) {
  const name = previewName(String(number));
  const active = new Set(
    names.filter((n) => /^cahier-de-corpus-pr-[1-9][0-9]*$/.test(n)),
  );
  return active.has(name) || active.size < PREVIEW_MAX;
}
export async function workerArtifact(bytes: Buffer, digest: string) {
  assert.ok(bytes.length <= 16 * 1024 * 1024, "Artefact trop volumineux.");
  assert.equal(
    `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    digest,
    "Empreinte GitHub différente.",
  );
  return new Promise<Buffer>((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      let result: Buffer | undefined;
      zip.on("error", reject);
      zip.on("end", () =>
        result
          ? resolve(result)
          : reject(new Error("Worker absent de l’artefact.")),
      );
      zip.on("entry", (entry) => {
        if (
          entry.fileName !== "index.js" ||
          result ||
          entry.uncompressedSize > 16 * 1024 * 1024 ||
          ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
        ) {
          zip.close();
          reject(new Error("Contenu inattendu dans l’artefact."));
          return;
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) {
            zip.close();
            reject(error);
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on("error", reject);
          stream.on("data", (chunk) => {
            size += chunk.length;
            if (size > 16 * 1024 * 1024) {
              stream.destroy();
              zip.close();
              reject(new Error("Worker trop volumineux."));
            } else chunks.push(chunk);
          });
          stream.on("end", () => {
            result = Buffer.concat(chunks);
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}
export function workerUpload(
  code: Buffer,
  origin: string,
  keys: { admin: string; reader: string },
  botId: PreviewBotId = { enabled: false, preserveSecret: false },
  projectSlug?: string,
) {
  previewOrigin(origin, undefined, projectSlug);
  assert.ok(!botId.enabled || botId.preserveSecret, "Secret BotID requis.");
  assert.ok(
    keys.admin.length >= 32 &&
      keys.reader.length >= 32 &&
      keys.admin !== keys.reader,
  );
  const bindings = [
    {
      type: "durable_object_namespace",
      name: "ARCHIVE",
      class_name: "CahierArchive",
    },
    ...Object.entries({
      APP_ENV: "preview",
      SECURE_COOKIES: "true",
      PUBLIC_APP_ORIGIN: origin,
      CAHIER_BOTID_REQUIRED: String(botId.enabled),
      ...(projectSlug
        ? { CAHIER_PREVIEW_VERCEL_PROJECT_SLUG: projectSlug }
        : {}),
    }).map(([name, text]) => ({ type: "plain_text", name, text })),
    { type: "secret_text", name: "CAHIER_ADMIN_TOKEN", text: keys.admin },
    { type: "secret_text", name: "CAHIER_VIEWER_TOKEN", text: keys.reader },
    ...(botId.preserveSecret
      ? [{ type: "inherit", name: "CAHIER_BOTID_SECRET" }]
      : []),
  ];
  const form = new FormData();
  form.set(
    "metadata",
    new Blob(
      [
        JSON.stringify({
          main_module: "index.js",
          compatibility_date: "2026-10-24",
          compatibility_flags: [
            "nodejs_compat",
            "global_fetch_strictly_public",
          ],
          bindings,
          exports: {
            CahierArchive: { type: "durable-object", storage: "sqlite" },
          },
          observability: { enabled: false },
        }),
      ],
      { type: "application/json" },
    ),
  );
  form.set(
    "index.js",
    new Blob([new Uint8Array(code)], { type: "application/javascript+module" }),
    "index.js",
  );
  return form;
}
export async function previewKeys(
  vercel: Api,
  pr: PreviewPR,
  projectId = previewProject(),
) {
  previewProject(
    { CAHIER_PREVIEW_VERCEL_PROJECT_ID: projectId },
    targets.project,
  );
  // Test-only keys are encrypted in the project's branch-scoped Preview settings.
  // They can be retrieved by the owner there; never print or publish them in CI.
  const keys: Record<string, string> = {};
  const existing = await vercel(
    `/v10/projects/${projectId}/env?gitBranch=${encodeURIComponent(pr.head.ref)}`,
  );
  for (const role of ["admin", "reader"]) {
    const key = `CAHIER_PREVIEW_PR_${pr.number}_${role.toUpperCase()}_KEY`;
    const env = existing.envs.find(
      (e: { key: string; gitBranch?: string }) =>
        e.key === key && e.gitBranch === pr.head.ref,
    );
    if (env) {
      const value = await vercel(
        `/v1/projects/${projectId}/env/${encodeURIComponent(env.id)}?decrypt=true`,
      );
      assert.equal(value.key, key);
      assert.equal(value.gitBranch, pr.head.ref);
      assert.ok(typeof value.value === "string" && value.value.length >= 32);
      keys[role] = value.value;
    } else {
      keys[role] = randomBytes(32).toString("hex");
      await vercel(`/v10/projects/${projectId}/env`, "POST", {
        key,
        value: keys[role],
        type: "encrypted",
        target: ["preview"],
        gitBranch: pr.head.ref,
      });
    }
  }
  return { admin: keys.admin, reader: keys.reader };
}
export async function createPreview(
  vercel: Api,
  cf: Api,
  pr: PreviewPR,
  code: Buffer,
  pause = () => new Promise<void>((r) => setTimeout(r, 3000)),
  existingId?: string,
  projectId = previewProject(),
  workerExists = false,
) {
  previewProject(
    { CAHIER_PREVIEW_VERCEL_PROJECT_ID: projectId },
    targets.project,
  );
  validatePR(pr);
  const name = previewName(String(pr.number));
  const backend = `https://${name}.${targets.workersSubdomain}.workers.dev`;
  const project = await vercel(`/v9/projects/${projectId}`);
  assert.equal(project.accountId, targets.team);
  assert.equal(project.id, projectId);
  assert.equal(project.link?.type, "github");
  assert.equal(String(project.link?.repoId), String(targets.repoId));
  const projectSlug = targets.previewProjectSlug;
  if (projectSlug) assert.equal(project.name, projectSlug);
  const botId = await previewBotId(vercel, cf, pr, projectId, workerExists);
  if (botId.enabled)
    assert.equal(
      project.oidcTokenConfig?.enabled,
      true,
      "Activer OIDC pour BotID.",
    );
  const keys = await previewKeys(vercel, pr, projectId);
  if (existingId) assert.match(existingId, /^dpl_[A-Za-z0-9]+$/);
  let deployment =
    existingId && (await vercel(`/v13/deployments/${existingId}`));
  if (deployment) {
    assert.equal(deployment.projectId, projectId);
    assert.ok(deployment.target === null || deployment.target === "preview");
    assert.equal(deployment.meta?.githubCommitSha, pr.head.sha);
    assert.equal(deployment.meta?.cahierPreviewPr, String(pr.number));
  }
  // A previous build may have inlined a different client-side flag.
  if (
    !deployment ||
    deployment.meta?.cahierPreviewBotId !== String(botId.enabled)
  )
    deployment = await vercel("/v13/deployments", "POST", {
      name: project.name,
      project: projectId,
      // The REST API selects standard Preview when target is omitted.
      gitSource: {
        type: "github",
        repoId: String(targets.repoId),
        ref: pr.head.ref,
        sha: pr.head.sha,
      },
      gitMetadata: {
        commitSha: pr.head.sha,
        commitRef: pr.head.ref,
        ci: true,
        ciType: "github-actions",
      },
      meta: {
        githubCommitSha: pr.head.sha,
        cahierPreviewPr: String(pr.number),
        cahierPreviewWorker: name,
        cahierPreviewBotId: String(botId.enabled),
      },
      projectSettings: {
        framework: "nextjs",
        nodeVersion: "24.x",
        installCommand: "npm ci",
        buildCommand: "npm run build:vercel",
        outputDirectory: null,
      },
      env: {
        CAHIER_BACKEND_URL: backend,
        CAHIER_BOTID_ENABLED: String(botId.enabled),
      },
      build: {
        env: {
          CAHIER_BACKEND_URL: backend,
          CAHIER_BOTID_ENABLED: String(botId.enabled),
        },
      },
    });
  const id = deployment.id;
  assert.match(id, /^dpl_[A-Za-z0-9]+$/);
  for (let attempt = 0; attempt < 200; attempt++) {
    assert.equal(deployment.id, id);
    assert.equal(deployment.projectId, projectId);
    assert.ok(deployment.target === null || deployment.target === "preview");
    assert.equal(deployment.meta?.githubCommitSha, pr.head.sha);
    assert.equal(deployment.meta?.cahierPreviewPr, String(pr.number));
    assert.equal(deployment.meta?.cahierPreviewBotId, String(botId.enabled));
    if (deployment.readyState === "READY") break;
    assert.ok(
      !["ERROR", "CANCELED"].includes(deployment.readyState),
      `Aperçu ${id} : ${deployment.readyState}.`,
    );
    await pause();
    deployment = await vercel(`/v13/deployments/${id}`);
  }
  assert.equal(
    deployment.readyState,
    "READY",
    `Vérifier ${id} avant une nouvelle création.`,
  );
  const origin = previewOrigin(
    `https://${deployment.url}`,
    targets.teamSlug,
    projectSlug,
  );
  assert.deepEqual(
    await previewBotId(vercel, cf, pr, projectId, workerExists),
    botId,
    "Configuration BotID modifiée pendant le build ; relancer la réconciliation.",
  );
  await cf(
    `/workers/scripts/${name}`,
    "PUT",
    workerUpload(code, origin, keys, botId, projectSlug),
  );
  await cf(`/workers/scripts/${name}/subdomain`, "POST", {
    enabled: true,
    previews_enabled: false,
  });
  // Schedules are explicit and empty, including when updating an existing preview.
  await cf(`/workers/scripts/${name}/schedules`, "PUT", []);
  return { id, origin, backend, keys, botIdEnabled: botId.enabled };
}
export async function deletePreview(
  cf: Api,
  vercel: Api,
  number: number,
  deployments: { uid: string; meta?: Record<string, string> }[],
  workerExists: boolean,
  projectId = previewProject(),
  branch?: string,
) {
  previewProject(
    { CAHIER_PREVIEW_VERCEL_PROJECT_ID: projectId },
    targets.project,
  );
  const name = previewName(String(number));
  if (workerExists) {
    const settings = await cf(`/workers/scripts/${name}/settings`);
    assert.ok(
      settings.bindings.some(
        (b: { name: string; type: string; text?: string }) =>
          b.name === "APP_ENV" &&
          b.type === "plain_text" &&
          b.text === "preview",
      ),
      "Suppression limitée aux Workers de préproduction.",
    );
    assert.ok(
      settings.bindings.every(
        (b: { type: string; script_name?: string }) =>
          b.type !== "durable_object_namespace" ||
          !b.script_name ||
          b.script_name === name,
      ),
      "Namespace externe interdit.",
    );
    const form = new FormData();
    form.set(
      "metadata",
      new Blob(
        [
          JSON.stringify({
            main_module: "index.js",
            compatibility_date: "2026-10-24",
            bindings: [
              { type: "plain_text", name: "APP_ENV", text: "preview" },
            ],
            exports: {
              CahierArchive: { type: "durable-object", state: "deleted" },
            },
          }),
        ],
        { type: "application/json" },
      ),
    );
    form.set(
      "index.js",
      new Blob(
        ["export default {fetch(){return new Response(null,{status:410})}}"],
        { type: "application/javascript+module" },
      ),
      "index.js",
    );
    await cf(`/workers/scripts/${name}`, "PUT", form);
    await cf(`/workers/scripts/${name}`, "DELETE");
  }
  for (const d of deployments)
    if (
      d.meta?.cahierPreviewPr === String(number) &&
      d.meta?.cahierPreviewWorker === name
    ) {
      assert.match(d.uid, /^dpl_[A-Za-z0-9]+$/);
      await vercel(`/v13/deployments/${d.uid}`, "DELETE");
    }
  const envs = await vercel(`/v10/projects/${projectId}/env`);
  for (const e of envs.envs)
    if (
      new RegExp(`^CAHIER_PREVIEW_PR_${number}_(ADMIN|READER)_KEY$`).test(
        e.key,
      ) ||
      (branch &&
        e.gitBranch === branch &&
        [
          "CAHIER_BOTID_ENABLED",
          "CAHIER_BOTID_SECRET",
          "CAHIER_BACKEND_URL",
        ].includes(e.key) &&
        e.target.length === 1 &&
        e.target[0] === "preview" &&
        !e.customEnvironmentIds?.length)
    ) {
      assert.deepEqual(e.target, ["preview"]);
      await vercel(
        `/v9/projects/${projectId}/env/${encodeURIComponent(e.id)}`,
        "DELETE",
      );
    }
}
