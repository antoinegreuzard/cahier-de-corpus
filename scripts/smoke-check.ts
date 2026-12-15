import assert from "node:assert/strict";
import { parseFragment } from "parse5";
import { SITE_NAME } from "../shared/branding.ts";

export type SmokeResponse = {
  status: number;
  body: string;
  headers?: Record<string, string>;
};
export async function verifyDeployment(
  origin: string,
  get: (path: string) => Promise<SmokeResponse>,
  backendOnly = false,
  siteName = SITE_NAME,
) {
  if (!backendOnly) {
    const page = await get("/");
    assert.equal(
      page.status,
      200,
      "La page de connexion doit être disponible.",
    );
    const title = /<title>([^<]*)<\/title>/u.exec(page.body)?.[1] || "";
    const [titleText] = parseFragment(title).childNodes;
    assert.equal(
      titleText && "value" in titleText ? titleText.value : "",
      siteName,
      "Le titre doit correspondre au nom configuré pour le site.",
    );
    assert.match(
      page.body,
      /Entrer dans les archives/,
      "Le contrôle de session SSR doit fonctionner.",
    );
    assert.match(page.headers?.["cache-control"] || "", /no-store/);
    const policy = page.headers?.["content-security-policy"] || "";
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
    assert.ok(nonce, "Nonce CSP absent.");
    assert.ok(
      !policy.includes("unsafe-inline"),
      "Scripts inline globaux interdits.",
    );
    assert.ok(
      page.body.includes(`nonce="${nonce}"`),
      "Nonce absent des scripts Next.",
    );
    const assets = [
      ...new Set(
        [
          ...page.body.matchAll(/(?:src|href)="(\/_next\/static\/[^" ]+)"/g),
        ].map((match) => match[1]),
      ),
    ];
    assert.ok(
      assets.some((asset) => asset.endsWith(".js")),
      "Bundle JavaScript absent.",
    );
    assert.ok(
      assets.some((asset) => asset.endsWith(".css")),
      "Styles compilés absents.",
    );
    for (const asset of assets) {
      const response = await get(asset);
      assert.equal(response.status, 200, `Ressource absente : ${asset}`);
      assert.ok(response.body.length > 0);
    }
    for (const path of [
      "/_vercel/insights/script.js",
      "/_vercel/speed-insights/script.js",
    ]) {
      const script = await get(path);
      assert.equal(script.status, 200, `Collecteur indisponible : ${path}`);
      assert.ok(
        script.body.length > 0 && !script.body.trimStart().startsWith("<"),
      );
    }
  }
  const health = await get("/api/health");
  assert.equal(health.status, 200, "L’API doit être disponible.");
  assert.equal(JSON.parse(health.body).ok, true);
  const access = await get("/api/access");
  assert.equal(access.status, 200);
  assert.equal(
    JSON.parse(access.body).allowed,
    false,
    "Les archives doivent rester privées.",
  );
  for (const path of ["/api/documents", "/api/export"]) {
    const response = await get(path);
    assert.equal(response.status, 401, `Accès sans clé interdit : ${path}`);
  }
  const retiredFeed = await get("/feed.xml");
  assert.equal(retiredFeed.status, 410, "Le flux RSS doit être supprimé.");
  assert.equal(retiredFeed.body, "", "Aucun contenu RSS ne doit subsister.");
  console.log(
    `Disponibilité, ressources, API et accès privé vérifiés : ${origin}`,
  );
}
