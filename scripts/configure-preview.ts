import assert from "node:assert/strict";
import { deploymentTargets, previewProject } from "./preview-deploy.ts";

export async function configurePreview(
  environment: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
  checkOnly = false,
) {
  const targets = deploymentTargets(environment);
  const projectId = previewProject(environment);
  const token = environment.VERCEL_PREVIEW_TOKEN;
  assert.ok(
    token,
    "VERCEL_PREVIEW_TOKEN requis, sans repli vers VERCEL_TOKEN.",
  );
  async function api(path: string, method = "GET", body?: unknown) {
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", targets.team);
    const response = await request(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    // API bodies can contain credentials. Never include them in diagnostics.
    assert.ok(
      response.ok,
      `Configuration aperçu : ${method} ${url.pathname} (${response.status}).`,
    );
    return response.json();
  }
  const path = `/v9/projects/${projectId}`;
  const project = await api(path);
  function identity(value: typeof project) {
    assert.equal(value.id, projectId, "Projet Vercel inattendu.");
    assert.equal(value.accountId, targets.team, "Équipe Vercel inattendue.");
    if (value.link) {
      assert.equal(value.link.type, "github", "Fournisseur Git inattendu.");
      assert.equal(
        String(value.link.repoId),
        String(targets.repoId),
        "Dépôt Git inattendu.",
      );
    }
    assert.ok(
      ["prod_deployment_urls_and_all_previews", "all"].includes(
        value.ssoProtection?.deploymentType,
      ),
      "Activer la protection Vercel standard du projet dédié avant de continuer.",
    );
    assert.ok(
      Object.values(value.protectionBypass || {}).some(
        (bypass) =>
          (bypass as { scope?: string }).scope === "automation-bypass",
      ),
      "Configurer l’accès d’automatisation du projet dédié avant de continuer.",
    );
  }
  identity(project);
  const initial = await api(
    `/v6/deployments?projectId=${projectId}&target=production&state=READY&limit=1`,
  );
  assert.ok(
    initial.deployments?.some(
      (deployment: {
        uid?: string;
        projectId?: string;
        target?: string;
        state?: string;
      }) =>
        /^dpl_[A-Za-z0-9]+$/.test(deployment.uid || "") &&
        deployment.projectId === projectId &&
        deployment.target === "production" &&
        deployment.state === "READY",
    ),
    "Initialiser le projet dédié avec une page statique de confiance avant la liaison Git.",
  );
  const gitProviderOptions = {
    ...project.gitProviderOptions,
    createDeployments: "disabled",
    gitCommitStatus: true,
    consolidatedGitCommitStatus: {
      ...project.gitProviderOptions?.consolidatedGitCommitStatus,
      enabled: false,
      propagateFailures:
        project.gitProviderOptions?.consolidatedGitCommitStatus
          ?.propagateFailures ?? true,
    },
  };
  const settings = {
    framework: "nextjs",
    nodeVersion: "24.x",
    installCommand: "npm ci",
    buildCommand: "npm run build:vercel",
    outputDirectory: null,
    autoAssignCustomDomains: false,
    gitForkProtection: true,
    gitProviderOptions,
  };
  function verifySettings(value: typeof project) {
    identity(value);
    for (const [key, setting] of Object.entries(settings))
      assert.deepEqual(
        value[key],
        setting,
        `Réglage d’aperçu non confirmé : ${key}.`,
      );
  }
  if (!checkOnly) {
    const changed = Object.entries(settings).some(
      ([key, value]) => JSON.stringify(project[key]) !== JSON.stringify(value),
    );
    if (changed) await api(path, "PATCH", settings);
    verifySettings(await api(path));
    // Configure Git reporting before linking; linking never deploys sources here.
    if (!project.link)
      await api(`${path}/link`, "POST", { type: "github", repo: targets.repo });
  }
  const confirmed = await api(path);
  verifySettings(confirmed);
  assert.ok(confirmed.link, "Liaison GitHub du projet d’aperçu absente.");
  return { projectId, repository: targets.repo, configured: true };
}

if (import.meta.main) {
  assert.ok(
    process.argv.slice(2).every((arg) => arg === "--check"),
    "Seule l’option --check est acceptée.",
  );
  try {
    const result = await configurePreview(
      process.env,
      fetch,
      process.argv.includes("--check"),
    );
    console.log(
      `${result.projectId} : configuration et liaison ${result.repository} vérifiées. Aucun déploiement lancé.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Configuration de l’aperçu impossible.",
    );
    process.exitCode = 1;
  }
}
