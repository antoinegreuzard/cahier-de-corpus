import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import {
  targets,
  previewProject,
  availablePreview,
  createPreview,
  deletePreview,
  validatePR,
  workerArtifact,
  type PreviewPR,
  type Api,
} from "./preview-deploy.ts";
import { previewName, previewOrigin } from "../shared/preview.ts";
import { verifyPreview } from "./preview-smoke.ts";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} requis.`);
  return value;
};
function client(origin: string, token: string, prefix = "", team = false): Api {
  return async (path, method = "GET", body) => {
    assert.ok(path.startsWith("/") && !path.startsWith("//"));
    const url = new URL(prefix + path, origin);
    assert.equal(url.origin, origin);
    if (team) url.searchParams.set("teamId", targets.team);
    const multipart = body instanceof FormData;
    const response = await fetch(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(!multipart ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined
        ? { body: multipart ? body : JSON.stringify(body) }
        : {}),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const code = String(failure?.error?.code || "");
      throw new Error(
        `API ${url.hostname} ${url.pathname} : ${response.status}${/^[a-zA-Z0-9_-]{1,80}$/.test(code) ? ` (${code})` : ""}.`,
      );
    }
    if (response.status === 204) return null;
    const result = await response.json();
    if (origin === "https://api.cloudflare.com") {
      assert.equal(result.success, true);
      return result.result;
    }
    return result;
  };
}
const projectId = previewProject();
const ghToken = required("GH_TOKEN"),
  vercelToken = required("VERCEL_TOKEN");
const github = client(
  "https://api.github.com",
  ghToken,
  `/repos/${targets.repo}`,
);
const cf = client(
  "https://api.cloudflare.com",
  required("CAHIER_PREVIEW_CLOUDFLARE_API_TOKEN"),
  `/client/v4/accounts/${targets.account}`,
);
const vercel = client("https://api.vercel.com", vercelToken, "", true);
const project = await vercel(`/v9/projects/${projectId}`);
assert.equal(project.id, projectId);
assert.equal(project.accountId, targets.team);
const open: PreviewPR[] = [];
for (let page = 1; ; page++) {
  const prs = await github(`/pulls?state=open&per_page=100&page=${page}`);
  open.push(...prs);
  if (prs.length < 100) break;
}
let workers: { id: string }[] = await cf("/workers/scripts");
const deployments: {
  uid: string;
  meta?: Record<string, string>;
  state: string;
  url: string;
}[] = [];
let until = "";
do {
  const page = await vercel(
    `/v6/deployments?projectId=${projectId}&target=preview&limit=100${until ? `&until=${until}` : ""}`,
  );
  deployments.push(...page.deployments);
  until = page.pagination?.next ? String(page.pagination.next) : "";
} while (until);
const ownedIds = new Set(
  [
    ...workers.map(
      (w) => /^cahier-de-corpus-pr-([1-9][0-9]*)$/.exec(w.id)?.[1],
    ),
    ...deployments.map((d) => d.meta?.cahierPreviewPr),
    ...(await vercel(`/v10/projects/${projectId}/env`)).envs.map(
      (e: { key: string; target: string[] }) =>
        e.target.length === 1 && e.target[0] === "preview"
          ? /^CAHIER_PREVIEW_PR_([1-9][0-9]*)_(ADMIN|READER)_KEY$/.exec(
              e.key,
            )?.[1]
          : undefined,
    ),
  ].filter((s): s is string => !!s),
);
for (const id of ownedIds) {
  if (open.some((p) => String(p.number) === id)) continue;
  // Verify the PR really is closed; a truncated list must never trigger deletion.
  const closed = await github(`/pulls/${id}`);
  assert.equal(closed.state, "closed");
  const name = previewName(id);
  await deletePreview(
    cf,
    vercel,
    Number(id),
    deployments,
    workers.some((w) => w.id === name),
    projectId,
    open.some((p) => p.head.ref === closed.head.ref)
      ? undefined
      : closed.head.ref,
  );
  workers = workers.filter((w) => w.id !== name);
  console.log(`Aperçu PR ${id} supprimé avec ses données et ses clés de test.`);
}
for (const pr of open.sort((a, b) => a.number - b.number)) {
  if (pr.head.repo?.id !== targets.repoId) continue;
  validatePR(pr);
  if (
    !availablePreview(
      workers.map((w) => w.id),
      pr.number,
    )
  ) {
    console.log(`PR ${pr.number} en attente : trois aperçus actifs.`);
    continue;
  }
  const old = deployments.find(
    (d) =>
      d.state === "READY" &&
      d.meta?.cahierPreviewPr === String(pr.number) &&
      d.meta?.githubCommitSha === pr.head.sha,
  );
  if (old && workers.some((w) => w.id === previewName(String(pr.number)))) {
    const confirmed = await github(
      `/deployments?sha=${pr.head.sha}&environment=${encodeURIComponent(`Preview PR ${pr.number}`)}`,
    );
    if (
      confirmed.length &&
      (await github(`/deployments/${confirmed[0].id}/statuses`))[0]?.state ===
        "success"
    )
      continue;
  }
  // Only a successful run of this exact workflow and head commit is eligible.
  const runs = await github(
    `/actions/workflows/ci.yml/runs?event=pull_request&status=success&head_sha=${pr.head.sha}&per_page=100`,
  );
  const run = runs.workflow_runs.find(
    (r: {
      head_sha: string;
      head_repository: { id: number };
      path: string;
      conclusion: string;
    }) =>
      r.head_sha === pr.head.sha &&
      r.head_repository?.id === targets.repoId &&
      r.path === ".github/workflows/ci.yml" &&
      r.conclusion === "success",
  );
  if (!run) continue;
  const artifacts = await github(`/actions/runs/${run.id}/artifacts`);
  const artifact = artifacts.artifacts.find(
    (a: { name: string; expired: boolean }) =>
      a.name === "preview-worker" && !a.expired,
  );
  if (!artifact) {
    // No workflow of this repository builds it: never skip a preview silently.
    console.error(
      `PR ${pr.number} non déployée : l’exécution ${run.id} de la CI ne fournit pas l’artefact « preview-worker ». Voir docs/previews.md.`,
    );
    process.exitCode = 1;
    continue;
  }
  assert.ok(artifact.size_in_bytes <= 16 * 1024 * 1024);
  const redirect = await fetch(
    `https://api.github.com/repos/${targets.repo}/actions/artifacts/${artifact.id}/zip`,
    {
      headers: { Authorization: `Bearer ${ghToken}` },
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    },
  );
  assert.equal(redirect.status, 302);
  const location = new URL(redirect.headers.get("location")!);
  assert.ok(
    location.protocol === "https:" &&
      !location.username &&
      !location.password &&
      (location.hostname.endsWith(".blob.core.windows.net") ||
        location.hostname.endsWith(".githubusercontent.com")),
  );
  // The signed download URL receives no GitHub, Cloudflare or Vercel credentials.
  const download = await fetch(location, {
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  assert.equal(download.status, 200);
  const reader = download.body!.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      assert.ok(size <= 16 * 1024 * 1024);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const code = await workerArtifact(Buffer.concat(chunks), artifact.digest);
  // Recheck after downloads, since a PR can move or close during the run.
  const current = await github(`/pulls/${pr.number}`);
  validatePR(current);
  if (current.head.sha !== pr.head.sha) continue;
  const deployment = await createPreview(
    vercel,
    cf,
    pr,
    code,
    undefined,
    old?.uid,
    projectId,
    workers.some((w) => w.id === previewName(String(pr.number))),
  );
  const bypass = Object.entries(project.protectionBypass || {}).find(
    ([, v]) => (v as { scope: string }).scope === "automation-bypass",
  )?.[0];
  assert.ok(bypass, "Accès automatisé Vercel existant introuvable.");
  await verifyPreview(
    deployment.origin,
    deployment.backend,
    deployment.keys,
    bypass,
    fetch,
    deployment.botIdEnabled,
  );
  if (!workers.some((w) => w.id === previewName(String(pr.number))))
    workers.push({ id: previewName(String(pr.number)) });
  const record = await github("/deployments", "POST", {
    ref: pr.head.sha,
    auto_merge: false,
    required_contexts: [],
    environment: `Preview PR ${pr.number}`,
    transient_environment: true,
    production_environment: false,
    description: "Préproduction isolée — données fictives",
  });
  await github(`/deployments/${record.id}/statuses`, "POST", {
    state: "success",
    environment_url: previewOrigin(
      deployment.origin,
      targets.teamSlug,
      targets.previewProjectSlug,
    ),
    auto_inactive: true,
    description: "Sessions, données privées et téléchargements vérifiés",
  });
  const summary = `PR ${pr.number} : ${deployment.origin} — commit ${pr.head.sha.slice(0, 7)}, données fictives.\n`;
  console.log(summary.trim());
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
}
