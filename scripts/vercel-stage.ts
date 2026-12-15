import { backendOrigin } from "../shared/backend.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyPromotion, type Deployment } from "./promotion.ts";

type BuildFile = { file: string; data: string; encoding: "base64" };

// Read the tested commit's Git objects, never the working tree. Untracked local
// data, generated builds and credentials cannot enter a deployment upload.
export async function sourceBuildFiles(
  root: string,
  commit: string,
): Promise<BuildFile[]> {
  assert.match(commit, /^[a-f0-9]{40}$/);
  const git = (args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { maxBuffer: 20 * 1024 * 1024 });
  const entries = git(["ls-tree", "-r", "-z", commit])
    .toString()
    .split("\0")
    .filter(Boolean);
  const exact = new Set([
    "package.json",
    "package-lock.json",
    "scripts/eslint/package.json",
    "scripts/eslint/index.mjs",
    "tsconfig.json",
    "next.config.ts",
    "proxy.ts",
    "instrumentation-client.ts",
    "vercel.json",
    ".node-version",
    "public/favicon.svg",
    "public/connection.css",
  ]);
  const files: BuildFile[] = [];
  let total = 0;
  for (const entry of entries) {
    const match = /^(\d+) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match) continue;
    const [, mode, object, file] = match;
    const allowed =
      exact.has(file) ||
      (file.split("/").every((part) => !part.startsWith(".")) &&
        /^(app|src|lib|shared)\/[A-Za-z0-9_./[\]-]+\.(?:ts|tsx|scss)$/.test(
          file,
        ));
    if (!allowed) continue;
    assert.ok(
      mode === "100644" || mode === "100755",
      "Lien symbolique interdit dans les sources.",
    );
    const data = git(["cat-file", "blob", object]);
    total += data.length;
    assert.ok(
      total <= 16 * 1024 * 1024 && files.length < 1000,
      "Sources trop volumineuses.",
    );
    files.push({ file, data: data.toString("base64"), encoding: "base64" });
  }
  for (const required of [
    "app/layout.tsx",
    "app/page.tsx",
    "package-lock.json",
    "package.json",
    "proxy.ts",
    "instrumentation-client.ts",
    "next.config.ts",
    "vercel.json",
  ])
    assert.ok(
      files.some((f) => f.file === required),
      `Source requise absente : ${required}`,
    );
  const pkg = JSON.parse(
    Buffer.from(
      files.find((f) => f.file === "package.json")!.data,
      "base64",
    ).toString(),
  );
  assert.equal(pkg.dependencies.next, "16.5.1", "Version Next.js non validée.");
  return files;
}

export async function stageVercel(
  options: {
    root: string;
    projectId: string;
    teamId: string;
    token: string;
    commit: string;
    repoId: string;
    backend: string;
    publicOrigin?: string;
  },
  request: typeof fetch = fetch,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  announce: (id: string) => void = () => {},
) {
  const { projectId, teamId, token, commit, repoId, publicOrigin } = options;
  const backend = backendOrigin(options.backend);
  if (publicOrigin) {
    const url = new URL(publicOrigin);
    assert.ok(url.protocol === "https:" && url.origin === publicOrigin);
  }
  assert.match(projectId, /^prj_[A-Za-z0-9]+$/);
  assert.match(teamId, /^team_[A-Za-z0-9]+$/);
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(repoId, /^[1-9]\d{0,19}$/);
  assert.ok(token, "Jeton Vercel requis.");
  const files = await sourceBuildFiles(options.root, commit);
  const digest = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex");
  async function api<T>(path: string, body?: unknown): Promise<T> {
    const url = new URL(path, "https://api.vercel.com");
    assert.equal(url.origin, "https://api.vercel.com");
    url.searchParams.set("teamId", teamId);
    const response = await request(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(
        `API Vercel : ${url.pathname} a échoué (${response.status}).`,
      );
    return response.json();
  }
  const project = await api<{
    id: string;
    accountId: string;
    name: string;
    link?: { type: string; repoId: number | string };
  }>(`/v9/projects/${projectId}`);
  assert.equal(project.id, projectId, "Projet Vercel différent.");
  assert.equal(project.accountId, teamId, "Compte Vercel différent.");
  assert.match(project.name, /^[a-z0-9_][a-z0-9._-]*$/i);
  assert.equal(project.link?.type, "github", "Liaison GitHub requise.");
  assert.equal(String(project.link?.repoId), repoId, "Dépôt GitHub différent.");
  // Native Next build, staged without assigning the public domain.
  let deployment = await api<Deployment>(
    "/v13/deployments?skipAutoDetectionConfirmation=1",
    {
      name: project.name,
      project: projectId,
      target: "production",
      autoAssignCustomDomains: false,
      meta: { githubCommitSha: commit, sourceBuildSha256: digest },
      gitMetadata: {
        commitSha: commit,
        commitRef: "main",
        ci: true,
        ciType: "github-actions",
      },
      projectSettings: {
        framework: "nextjs",
        nodeVersion: "24.x",
        buildCommand: "npm run build:vercel",
        installCommand: "npm ci",
        outputDirectory: null,
      },
      env: {
        CAHIER_BACKEND_URL: backend,
        ...(publicOrigin ? { PUBLIC_APP_ORIGIN: publicOrigin } : {}),
      },
      gitSource: {
        type: "github",
        repoId,
        ref: "main",
        sha: commit,
      },
    },
  );
  assert.match(deployment.id, /^dpl_[A-Za-z0-9]+$/);
  announce(deployment.id); // Safe checkpoint for an interrupted or timed-out run.
  const id = deployment.id;
  for (let attempt = 0; attempt < 200; attempt++) {
    assert.equal(deployment.id, id);
    assert.equal(deployment.projectId, projectId);
    assert.equal(deployment.target, "production");
    assert.equal(deployment.meta?.githubCommitSha, commit);
    if (deployment.readyState === "READY") {
      const origin = `https://${deployment.url}`;
      const url = new URL(origin);
      assert.ok(
        url.origin === origin &&
          !url.username &&
          !url.password &&
          !url.port &&
          url.hostname.endsWith(".vercel.app"),
        "URL de déploiement inattendue.",
      );
      verifyPromotion(deployment, { origin, projectId, commit });
      return origin;
    }
    if (["ERROR", "CANCELED"].includes(deployment.readyState))
      throw new Error(`Déploiement ${id} : ${deployment.readyState}.`);
    await pause();
    deployment = await api<Deployment>(`/v13/deployments/${id}`);
  }
  throw new Error(
    `Déploiement ${id} non confirmé ; vérifier cet identifiant avant toute nouvelle création.`,
  );
}
