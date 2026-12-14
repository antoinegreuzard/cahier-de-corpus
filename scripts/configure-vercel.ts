import assert from "node:assert/strict";
import { targets } from "./preview-deploy.ts";
export async function configureVercel(
  token: string,
  request: typeof fetch = fetch,
) {
  assert.ok(token, "Jeton Vercel requis.");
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
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok)
      throw new Error(
        `Configuration Vercel : ${url.pathname} (${response.status}).`,
      );
    return response.json();
  }
  // This exact team was verified as Hobby through the account connection.
  // The CI token is scoped to this project and cannot read team billing.
  // Never upgrade a plan. Free Speed Insights uses the SDK and a Git deployment:
  // its CLI toggle targets Plus and returned HTTP 402 for this Hobby account.
  const project = await api(`/v9/projects/${targets.project}`);
  assert.equal(project.id, targets.project);
  assert.equal(project.accountId, targets.team);
  // Keep deployment statuses; only opt out of the beta Git-wide summary.
  // It remains pending for this API-driven pipeline with Git auto-deploys off.
  // GitHub Actions owns deployment records and per-PR environments. Disable
  // Vercel's duplicate GitHub records, not its individual commit statuses.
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
  await api(`/v9/projects/${targets.project}`, "PATCH", {
    framework: "nextjs",
    nodeVersion: "24.x",
    installCommand: "npm ci",
    buildCommand: "npm run build:vercel",
    outputDirectory: null,
    gitProviderOptions,
  });
  const configured = await api(`/v9/projects/${targets.project}`);
  assert.equal(configured.id, targets.project);
  assert.equal(configured.accountId, targets.team);
  assert.equal(
    configured.gitProviderOptions?.createDeployments,
    "disabled",
    "Vercel doit laisser GitHub Actions gérer les environnements de déploiement.",
  );
  assert.equal(
    configured.gitProviderOptions?.gitCommitStatus,
    true,
    "Les statuts de déploiement Vercel doivent rester actifs.",
  );
  assert.deepEqual(
    configured.gitProviderOptions?.consolidatedGitCommitStatus,
    gitProviderOptions.consolidatedGitCommitStatus,
    "Vercel n’a pas confirmé la désactivation du statut consolidé.",
  );
  for (const [key, value] of Object.entries(project.gitProviderOptions || {})) {
    if (
      key === "gitCommitStatus" ||
      key === "consolidatedGitCommitStatus" ||
      key === "createDeployments"
    )
      continue;
    assert.deepEqual(
      configured.gitProviderOptions?.[key],
      value,
      `Le réglage Git ${key} doit être conservé.`,
    );
  }
  const result = await api(
    `/web/insights/toggle?projectId=${targets.project}`,
    "POST",
    { value: true },
  );
  assert.equal(result.value, true, "Activation Analytics non confirmée.");
}
if (import.meta.main) {
  await configureVercel(process.env.VERCEL_TOKEN || "");
  console.log(
    "Next.js et Web Analytics configurés ; statuts Vercel individuels actifs, statut consolidé désactivé, environnements GitHub gérés par Actions, offre Speed Insights conservée.",
  );
}
