import { test, expect } from "../helpers/browser-fixtures.mjs";
import { createHash } from "node:crypto";
const auth = () => ({ authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` });
async function login(request, role = "reader") {
  const response = await request.post("/api/session", {
    data: {
      token:
        role === "admin"
          ? process.env.E2E_ADMIN_TOKEN
          : process.env.E2E_VIEWER_TOKEN,
    },
  });
  expect(response.ok()).toBe(true);
}
async function seed(request) {
  expect(
    (
      await request.post("/api/admin/import", {
        headers: auth(),
        data: {
          documents: [
            {
              sourceKey: "ssr-fixture.md",
              filename: "ssr-fixture.md",
              title: "Pièce confidentielle SSR 25821",
              content:
                "# Section réservée\n\nCONTENU_CHARGE_DIRECTEMENT_25821\n\n[Section locale](#section-réservée)",
            },
          ],
        },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post("/api/admin/publish", { headers: auth(), data: {} })
    ).ok(),
  ).toBe(true);
}

test("SSR renders metadata on direct routes; anonymous HTML/RSC never include private data, sessions and nonces stay isolated", async ({
  page,
  browser,
  fixtures,
}) => {
  await seed(page.request);
  await login(page.request, "admin");
  await page.context().addCookies([
    {
      name: "irrelevant_cookie",
      value: "must-not-be-forwarded",
      url: "http://127.0.0.1:3100",
    },
  ]);
  await fixtures([]);
  const listing = await page.request.get("/documents");
  expect(listing.ok()).toBe(true);
  const html = await listing.text();
  expect(html).toContain("Pièce confidentielle SSR 25821");
  expect(listing.headers()["cache-control"]).toContain("no-store");
  expect(listing.headers()["content-security-policy"]).not.toContain(
    "unsafe-inline",
  );
  const nonce = /'nonce-([^']+)'/.exec(
    listing.headers()["content-security-policy"],
  )[1];
  expect(html).toContain(`nonce="${nonce}"`);
  const requests = await (
    await page.request.get("http://127.0.0.1:3101/__requests")
  ).json();
  expect(requests).toHaveLength(1);
  expect(requests[0].path).toMatch(/^\/api\/page-data\?/);
  for (const req of requests) {
    expect(req.cookies).toEqual(["cahier_session"]);
    expect(req.authorization).toBe(false);
  }
  const fresh = await page.request.get("/documents");
  expect(fresh.headers()["content-security-policy"]).not.toContain(nonce);
  const documents = await (await page.request.get("/api/documents")).json();
  const id = documents.find(
    (d) => d.title === "Pièce confidentielle SSR 25821",
  ).id;
  const detail = await page.request.get(`/documents/${id}?version=1`);
  expect(await detail.text()).toContain("Pièce confidentielle SSR 25821");
  expect(await detail.text()).not.toContain("CONTENU_CHARGE_DIRECTEMENT_25821");
  const anon = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
  try {
    for (const route of [
      "/",
      "/documents",
      `/documents/${id}?version=1`,
      "/corpus",
      "/historique",
      "/journal",
      "/administration",
    ]) {
      for (const rsc of [false, true]) {
        const response = await anon.request.get(route, {
          headers: rsc ? { RSC: "1" } : {},
        });
        const body = await response.text();
        expect(body).not.toContain("Pièce confidentielle SSR 25821");
        expect(body).not.toContain("CONTENU_CHARGE_DIRECTEMENT_25821");
        if (rsc) {
          expect(response.headers()["content-type"]).toContain(
            "text/x-component",
          );
          expect(body).toContain('"allowed":false');
          expect(body).toContain('"seeds":{}');
        } else expect(body).toContain("Entrer dans les archives");
        expect(response.headers()["cache-control"]).toContain("no-store");
      }
    }
    await login(anon.request);
    const reader = await anon.request.get("/administration");
    expect(await reader.text()).toContain("Accès à l’atelier");
    expect(await reader.text()).not.toContain("Importer la librairie");
    const admin = await page.request.get("/administration");
    expect(await admin.text()).toContain("Importer la librairie");
  } finally {
    await anon.close();
  }
});

test("legacy bookmarks preserve versions, sections, archive members and snapshots; logout and expired history recheck access", async ({
  page,
  fixtures,
}) => {
  await seed(page.request);
  await login(page.request);
  const docs = await (await page.request.get("/api/documents")).json();
  const id = docs.find((d) => d.title === "Pièce confidentielle SSR 25821").id;
  const violations = [];
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      window.cspViolations.push(e.violatedDirective),
    );
  });
  page.on("pageerror", (e) => violations.push(e.message));
  await page.goto(`/#/documents/${id}?version=1#section-réservée`);
  await expect(page).toHaveURL(new RegExp(`/documents/${id}\\?version=1#`));
  await expect(
    page.getByText("CONTENU_CHARGE_DIRECTEMENT_25821", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Section locale" }),
  ).toHaveAttribute("href", "#" + encodeURIComponent("section-réservée"));
  const query = new URLSearchParams({
    path: "Dossier/Archive.zip",
    snapshot: "fixture-snapshot",
    member: "pièces/Protocole.md",
    fragment: "section-1",
  });
  await fixtures([
    {
      path: "/api/corpus/file?",
      prefix: true,
      json: {
        path: "Dossier/Archive.zip",
        snapshot: "fixture-snapshot",
        mime: "application/octet-stream",
        history: [],
        version: 2,
        bytes: 12,
      },
    },
  ]);
  await page.goto(`/#/corpus?${query}`);
  await expect(page).toHaveURL(`http://127.0.0.1:3100/corpus?${query}`);
  await expect(page.locator(".corpus-title")).toHaveText("Protocole.md");
  await page.reload();
  await expect(page.locator(".corpus-title")).toHaveText("Protocole.md");
  expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
  expect(violations).toEqual([]);
  await page.getByRole("button", { name: "Fermer la session" }).click();
  await expect(
    page.getByRole("heading", { name: "Entrer dans les archives" }),
  ).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Entrer dans les archives" }),
  ).toBeVisible();
  await expect(page.locator(".corpus-title")).toHaveCount(0);
  await login(page.request);
  await page.goto("/documents");
  await page.request.delete("/api/session");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Entrer dans les archives" }),
  ).toBeVisible();
});

test("originals larger than 4.5 MB use the direct API relay with byte-identical downloads", async ({
  page,
}) => {
  const original = Buffer.alloc(5 * 1024 * 1024, 65);
  original.write("%PDF-1.4\n%Synthetic fixture; no real corpus\n");
  const imported = await page.request.post("/api/admin/import", {
    headers: auth(),
    data: {
      documents: [
        {
          sourceKey: "large-next-fixture.pdf",
          filename: "large-next-fixture.pdf",
          title: "Fichier de test volumineux",
          mime: "application/pdf",
          dataBase64: original.toString("base64"),
        },
      ],
    },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  expect(
    (
      await page.request.post("/api/admin/publish", {
        headers: auth(),
        data: {},
      })
    ).ok(),
  ).toBe(true);
  await login(page.request);
  const docs = await (await page.request.get("/api/documents")).json();
  const doc = docs.find((d) => d.source_key === "large-next-fixture.pdf");
  const response = await page.request.get(
    `/api/documents/${doc.id}/download/${doc.version}`,
  );
  expect(response.ok()).toBe(true);
  const bytes = await response.body();
  expect(bytes.length).toBe(original.length);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    createHash("sha256").update(original).digest("hex"),
  );
  await page.goto(`/documents/${doc.id}`);
  await expect(
    page.getByRole("link", { name: "Fichier original", exact: true }),
  ).toHaveAttribute("href", `/api/documents/${doc.id}/download/${doc.version}`);
});

test("navigation signals progress immediately and session checks deduplicate without reloading on network errors", async ({
  page,
  fixtures,
}) => {
  await login(page.request);
  await page.goto("/");
  await fixtures([{ path: "/api/page-data?", prefix: true, delay: 900 }]);
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "Chargement de la page" }).first(),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/documents$/);
  await expect(
    page.getByRole("status", { name: "Chargement de la page" }),
  ).toHaveCount(0);
  await fixtures([
    {
      path: "/api/access",
      json: { error: "temporary" },
      status: 503,
      delay: 100,
    },
  ]);
  let navigations = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest()) navigations++;
  });
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("main").getByRole("alert")).toHaveText(
    "La vérification est momentanément indisponible.",
  );
  const calls = await (
    await page.request.get("http://127.0.0.1:3101/__requests")
  ).json();
  expect(calls.filter((r) => r.path === "/api/access")).toHaveLength(1);
  expect(navigations).toBe(0);
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
  await fixtures([]);
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(
    page.getByRole("navigation", { name: "Navigation principale" }),
  ).toBeVisible();
  expect(navigations).toBe(0);
});
