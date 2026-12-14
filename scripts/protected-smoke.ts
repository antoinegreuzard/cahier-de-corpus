import assert from "node:assert/strict";

// Reuse the automation credential previously used by `vercel curl`. The account
// token is sent only to the Vercel API, never to a deployment or a redirect.
export async function protectedGet(
  options: {
    origin: string;
    projectId: string;
    teamId: string;
    token: string;
  },
  request: typeof fetch = fetch,
) {
  const { origin, projectId, teamId, token } = options;
  const target = new URL(origin);
  assert.ok(
    target.protocol === "https:" && target.origin === origin,
    "Origine HTTPS exacte requise.",
  );
  assert.match(projectId, /^prj_[A-Za-z0-9]+$/);
  assert.match(teamId, /^team_[A-Za-z0-9]+$/);
  assert.ok(token, "Jeton Vercel requis.");
  async function api(path: string, allowMissing = false) {
    const url = new URL(path, "https://api.vercel.com");
    assert.equal(url.origin, "https://api.vercel.com");
    url.searchParams.set("teamId", teamId);
    const response = await request(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 404 && allowMissing) return null;
    if (!response.ok)
      throw new Error(`Contrôle Vercel indisponible (${response.status}).`);
    return response.json();
  }
  const host = encodeURIComponent(target.hostname);
  const deployment = await api(`/v13/deployments/${host}`, true);
  const destination = deployment || (await api(`/v4/aliases/${host}`));
  assert.equal(destination.projectId, projectId, "Destination hors projet.");
  assert.equal(destination.ownerId, teamId, "Destination hors équipe.");
  const project = await api(`/v9/projects/${projectId}`);
  assert.equal(project.id, projectId, "Projet différent.");
  assert.equal(project.accountId, teamId, "Équipe différente.");
  const bypass = Object.entries(
    (project.protectionBypass || {}) as Record<string, { scope: string }>,
  ).find(([, value]) => value.scope === "automation-bypass")?.[0];
  assert.ok(bypass, "Accès automatisé Vercel existant introuvable.");
  return async (path: string) => {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin, "Ressource hors origine interdite.");
    assert.ok(!url.username && !url.password, "Identifiants URL interdits.");
    const response = await request(url, {
      headers: { "x-vercel-protection-bypass": bypass },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    return {
      status: response.status,
      body: await response.text(),
      headers: {
        "cache-control": response.headers.get("cache-control") || "",
        "content-security-policy":
          response.headers.get("content-security-policy") || "",
      },
    };
  };
}
