import { test, expect } from "../helpers/browser-fixtures.mjs";
import AxeBuilder from "@axe-core/playwright";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../../shared/branding.ts";

async function readerLogin(page) {
  await page.getByLabel("Clé d’accès").fill(process.env.E2E_VIEWER_TOKEN);
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
}

test("Work receipt status never implies a live connection and keeps the last success visible after a failed transfer", async ({
  page,
  fixtures,
}) => {
  await fixtures([
    {
      path: "/api/overview",
      merge: {
        librarySyncFailed: true,
        librarySync: {
          method: "work",
          lastCompletedAt: "2026-10-25T06:52:51.749Z",
          active: { runId: "fixture", total: 6776, received: 6770 },
          lastAttempt: {
            at: "2026-10-25T08:15:01.811Z",
            operation: "begin",
            outcome: "failed",
            code: "CORPUS_CPU_LIMIT_REACHED",
          },
        },
      },
    },
  ]);
  await page.goto("/");
  await readerLogin(page);
  await page.getByRole("link", { name: "Gérer les archives" }).first().click();
  await page
    .getByLabel("Clé d’administration")
    .fill(process.env.E2E_ADMIN_TOKEN);
  await page.getByRole("button", { name: "Se connecter" }).click();
  const status = page.locator(".connection");
  await expect(status).toContainText("Réception depuis Work");
  await expect(status).toContainText("Dernier lot validé");
  await expect(status).toContainText("07:52");
  await expect(status).toContainText(/6\s770\s*\/\s*6\s776 fichiers reçus/);
  await expect(status).toContainText(
    "La préparation a dépassé le temps de calcul autorisé.",
  );
  await expect(status.locator(".connected")).toHaveCount(0);
  await expect(
    page.getByText("Librairie non connectée", { exact: true }),
  ).toHaveCount(0);
});

test("an administrator can start and monitor the configured corpus source", async ({
  page,
  fixtures,
}) => {
  await fixtures([
    { path: "/api/admin/status", merge: { corpusSyncAvailable: true } },
  ]);
  let state = null;
  await page.route("**/api/admin/corpus-sync", (route) => {
    const start = route.request().method() === "POST";
    if (start) state = "running";
    return route.fulfill({
      status: start ? 202 : 200,
      json: {
        source: "s3",
        job: state ? { state, at: "2026-10-25T06:52:51.749Z" } : null,
      },
    });
  });
  await page.goto("/");
  await readerLogin(page);
  await page.getByRole("link", { name: "Gérer les archives" }).first().click();
  await page
    .getByLabel("Clé d’administration")
    .fill(process.env.E2E_ADMIN_TOKEN);
  await page.getByRole("button", { name: "Se connecter" }).click();

  const start = page.getByRole("button", { name: "Lancer la synchronisation" });
  await expect(page.getByText("Source configurée · Amazon S3")).toBeVisible();
  await start.click();
  await expect(start).toBeDisabled();
  await expect(page.getByText(/Synchronisation en cours/)).toBeVisible();
  state = "complete";
  await expect(page.getByText(/Synchronisation terminée/)).toBeVisible();
  await expect(start).toBeEnabled();
});

test("configured account providers are accessible and the key remains a fallback", async ({
  page,
  fixtures,
}) => {
  await fixtures([
    {
      path: "/api/access",
      json: {
        private: true,
        allowed: false,
        role: null,
        providers: ["github", "google"],
      },
    },
  ]);
  await page.goto("/?auth_error=failed");
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Connexion refusée ou expirée",
  );
  await expect(
    page.getByRole("link", { name: "Continuer avec GitHub" }),
  ).toHaveAttribute("href", "/api/auth/github/start");
  await expect(
    page.getByRole("link", { name: "Continuer avec Google" }),
  ).toHaveAttribute("href", "/api/auth/google/start");
  await expect(page.getByLabel("Clé d’accès")).not.toBeVisible();
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.getByText("Utiliser une clé d’accès", { exact: true }).click();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
});

test("session restoration never displays the login form and header actions have distinct icons", async ({
  page,
  fixtures,
}) => {
  await page.goto("/");
  await readerLogin(page);
  await fixtures([{ path: "/api/access", delay: 300 }]);
  const response = await page.reload({ waitUntil: "domcontentloaded" });
  const html = await response.text();
  expect(html).toContain("Archives de recherche");
  expect(html).not.toContain('id="access-key"');
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Archives de recherche" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("link", { name: "Administration", exact: true })
      .locator("svg"),
  ).toHaveClass(/lucide-settings-2/);
  await expect(
    page.getByRole("button", { name: "Fermer la session" }).locator("svg"),
  ).toHaveClass(/lucide-log-out/);
});

test("a failed session check offers retry without briefly asking for a key", async ({
  page,
  fixtures,
}) => {
  await fixtures([
    { path: "/api/access", status: 503, json: { error: "Unavailable" } },
  ]);
  await page.goto("/");
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Impossible de vérifier votre session",
  );
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
  await fixtures([]);
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
});

test("reader and administrator can import, publish, search, compare and download original versions", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await readerLogin(page);
  await expect(
    page.getByRole("heading", { name: "Archives de recherche" }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Gérer les archives" }).first().click();
  await page
    .getByLabel("Clé d’administration")
    .fill(process.env.E2E_ADMIN_TOKEN);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(
    page.getByRole("heading", { name: "Importer la librairie" }),
  ).toBeVisible();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "suivi-test.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(
        "# Document de test\nUne observation indécidable.\n<script>window.pwned=true</script>",
      ),
    });
  await expect(page.locator(".notice[role=status]")).toContainText(
    "1 ajout(s)",
  );
  const unpublished = await page.request.get("/api/documents");
  expect(
    (await unpublished.json()).some((d) => d.source_key === "suivi-test.md"),
  ).toBe(false);
  await page.getByRole("button", { name: "Publier maintenant" }).click();
  await expect(page.locator(".notice[role=status]")).toContainText(
    "1 version(s) publiées.",
  );
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "suivi-test.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(
        "# Document de test\nObservation corrigée, toujours indécidable.",
      ),
    });
  await expect(page.locator(".notice[role=status]")).toContainText(
    "1 nouvelle(s) version(s)",
  );
  await page.getByRole("button", { name: "Publier maintenant" }).click();
  await expect(page.locator(".notice[role=status]")).toContainText(
    "1 version(s) publiées.",
  );
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  await readerLogin(page);
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Rechercher dans les documents" })
    .fill("indecidable");
  await expect(
    page.getByRole("heading", { name: "Document de test" }),
  ).toBeVisible();
  await page.getByRole("heading", { name: "Document de test" }).click();
  await expect(
    page.getByText("Observation corrigée, toujours indécidable."),
  ).toBeVisible();
  const original = await page
    .getByRole("link", { name: "Fichier original", exact: true })
    .getAttribute("href");
  expect(original).toMatch(/^\/api\/documents\/[a-f0-9]+\/download\/2$/u);
  const detail = await page.request.get(
    original.replace(/\/download\/2$/u, ""),
  );
  expect(detail.ok()).toBe(true);
  expect((await detail.json()).origin).toBe(FILE_IMPORT_ORIGIN);
  await page.getByRole("button", { name: "Comparer à la précédente" }).click();
  await expect(
    page.getByRole("heading", { name: "Différences avec la version 1" }),
  ).toBeVisible();
  await expect(page.locator(".diff .removed")).toContainText(
    "− Une observation indécidable.",
  );
  await expect(page.locator(".diff .added")).toContainText(
    "+ Observation corrigée, toujours indécidable.",
  );
  await page.getByLabel("Historique des versions").selectOption("1");
  await expect(page.getByText("Une observation indécidable.")).toBeVisible();
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  const downloadPromise = page.waitForEvent("download");
  await page
    .getByRole("link", { name: "Fichier original", exact: true })
    .click();
  expect((await downloadPromise).suggestedFilename()).toBe("suivi-test.md");
  await page.getByRole("link", { name: "Le journal", exact: true }).click();
  await expect
    .poll(() =>
      page.getByRole("heading", { name: "Documents publiés" }).count(),
    )
    .toBeGreaterThanOrEqual(2);
  await expect(page.locator(".change")).toHaveCount(0);
  await page
    .getByRole("link", { name: "Voir le détail dans l’historique" })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "L’historique", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".change").first()).toContainText(
    "Document de test",
  );
  await expect(page.locator(".change").first()).toHaveAttribute(
    "href",
    /version=2$/,
  );
  expect(errors).toEqual([]);
});

test("mobile navigation and reading do not overflow", async ({ page }) => {
  await seed(page, "mobile.md", "Lecture mobile", "Texte du parcours mobile.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await readerLogin(page);
  await expect(
    page.getByRole("heading", { name: "Archives de recherche" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Rechercher dans les documents" }),
  ).toBeVisible();
  await page.getByRole("heading", { name: "Lecture mobile" }).click();
  await expect(page.getByText("Texte du parcours mobile.")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

async function seed(page, sourceKey, title, content, origin) {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  const result = await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: [{ sourceKey, filename: sourceKey, title, content, origin }],
    },
  });
  expect(result.ok()).toBe(true);
  expect(
    (await page.request.post("/api/admin/publish", { headers, data: {} })).ok(),
  ).toBe(true);
}
async function accessible(page) {
  await expect(page).toHaveTitle("Cahier de corpus");
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((v) => ({
      rule: v.id,
      nodes: v.nodes.map((n) => ({
        target: n.target,
        reason: n.failureSummary,
      })),
    })),
  ).toEqual([]);
}

test("private login, logout and session renewal work without exposing archives", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  await accessible(page);
  await page.getByLabel("Clé d’accès").fill("incorrect");
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Clé incorrecte",
  );
  expect((await page.request.get("/api/export")).status()).toBe(401);
  await readerLogin(page);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Archives de recherche" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Fermer la session" }).click();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  expect((await page.request.get("/api/documents")).status()).toBe(401);
});

test("accessible overview, document search and reading, including an empty search", async ({
  page,
}) => {
  await seed(
    page,
    "accessibility.md",
    "Contrôle de lecture",
    "Observation destinée aux tests navigateur.",
    LEGACY_LIBRARY_IMPORT_ORIGIN,
  );
  await page.goto("/");
  await readerLogin(page);
  await expect(
    page.getByRole("heading", { name: "Archives de recherche" }),
  ).toBeVisible();
  await accessible(page);
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Rechercher dans les documents" })
    .fill("aucunresultatxyz");
  await expect(
    page.getByRole("heading", { name: "Aucun document ne correspond." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Effacer la recherche" }).click();
  await expect(
    page.getByRole("heading", { name: "Contrôle de lecture" }),
  ).toBeVisible();
  await accessible(page);
  await page.getByRole("heading", { name: "Contrôle de lecture" }).click();
  await expect(
    page.getByText("Observation destinée aux tests navigateur."),
  ).toBeVisible();
  await expect(
    page.getByText(FILE_IMPORT_ORIGIN, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(LEGACY_LIBRARY_IMPORT_ORIGIN, { exact: true }),
  ).toHaveCount(0);
  const detail = await page.request.get(`/api${new URL(page.url()).pathname}`);
  expect((await detail.json()).origin).toBe(LEGACY_LIBRARY_IMPORT_ORIGIN);
  await accessible(page);
});

test("administrator creates a dated research note and can export its original", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Clé d’accès").fill(process.env.E2E_ADMIN_TOKEN);
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  await page.getByRole("link", { name: "Gérer les archives" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Importer la librairie" }),
  ).toBeVisible();
  if (process.env.E2E_BACKEND === "cloud")
    await expect(
      page.getByRole("button", { name: "Publier le corpus maintenant" }),
    ).toBeDisabled();
  await accessible(page);
  await page.getByLabel("Titre", { exact: true }).fill("Note de vérification");
  await page
    .getByRole("combobox", { name: /^Catégorie/ })
    .selectOption("hypotheses");
  await page.getByLabel("Date du travail, si connue").fill("2026-10-23");
  await page
    .getByLabel("Contenu · Markdown accepté")
    .fill("Une hypothèse, sans conclusion de déchiffrement.");
  await page.getByRole("button", { name: "Enregistrer la note" }).click();
  await expect(page.locator(".notice[role=status]")).toContainText(
    "enregistrée",
  );
  await page.getByRole("button", { name: "Publier maintenant" }).click();
  await expect(page.locator(".notice[role=status]")).toContainText("publiées");
  const response = await page.request.get("/api/export");
  expect(response.ok()).toBe(true);
  const note = (await response.json()).documents.find(
    (d) => d.title === "Note de vérification",
  );
  expect(note.sourceDate).toBe("2026-10-23");
  expect(Buffer.from(note.dataBase64, "base64").toString()).toContain(
    "sans conclusion",
  );
});
