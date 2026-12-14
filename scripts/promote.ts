import { verifyPromotion } from "./promotion.ts";
import type { Deployment } from "./promotion.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} est requis pour la promotion.`);
  return value;
}
const origin = required("DEPLOYMENT_URL");
const deploymentUrl = new URL(origin);
if (
  deploymentUrl.protocol !== "https:" ||
  deploymentUrl.origin !== origin ||
  !deploymentUrl.hostname.endsWith(".vercel.app")
)
  throw new Error("Une origine de déploiement Vercel HTTPS est requise.");
const projectId = required("VERCEL_PROJECT_ID");
const teamId = required("VERCEL_ORG_ID");
const token = required("VERCEL_TOKEN");
const commit = required("GITHUB_SHA");

async function api<T>(path: string, method = "GET"): Promise<T> {
  const url = new URL(path, "https://api.vercel.com");
  url.searchParams.set("teamId", teamId);
  const response = await fetch(url, {
    method,
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(method === "POST" ? { body: "{}" } : {}),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw new Error(
      `API Vercel : ${method} ${path} a échoué (${response.status}).`,
    );
  return method === "POST" || response.status === 204
    ? (undefined as T)
    : response.json();
}

const deployment = await api<Deployment>(
  `/v13/deployments/${encodeURIComponent(deploymentUrl.hostname)}`,
);
verifyPromotion(deployment, { origin, projectId, commit });
// Use the team-scoped API directly: CLI promote first looks up a personal user,
// which can fail for a token that can already build and access this team project.
await api(
  `/v10/projects/${encodeURIComponent(projectId)}/promote/${encodeURIComponent(deployment.id)}`,
  "POST",
);
const deadline = Date.now() + 180000;
while (Date.now() < deadline) {
  const project = await api<{
    lastAliasRequest?: { toDeploymentId?: string; jobStatus?: string };
  }>(`/v9/projects/${encodeURIComponent(projectId)}?rollbackInfo=true`);
  const request = project.lastAliasRequest;
  if (
    request?.toDeploymentId === deployment.id &&
    request.jobStatus === "succeeded"
  ) {
    console.log(
      `Version vérifiée promue : ${deployment.id} (${commit.slice(0, 7)}).`,
    );
    process.exit(0);
  }
  if (
    request?.toDeploymentId === deployment.id &&
    request.jobStatus === "failed"
  )
    throw new Error("Vercel n’a pas pu attribuer les domaines de production.");
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
throw new Error("Promotion Vercel non confirmée après trois minutes.");
