import { test, expect } from "../helpers/browser-fixtures.mjs";
import AxeBuilder from "@axe-core/playwright";
async function login(page) {
  const r = await page.request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  expect(r.ok()).toBe(true);
}
test("document criteria survive direct reload and history; debounced typing retains focus", async ({
  page,
}) => {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  // A saved address may use decomposed accents.
  const folder = "Relevés/".normalize("NFD");
  await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: [
        {
          sourceKey: `${folder}etude.md`,
          filename: "etude.md",
          title: "Essai de recherche documentaire",
          content: "# Étude\n\ncomparaison spéciale",
          category: "travaux",
        },
        {
          sourceKey: `${folder}mesure.csv`,
          filename: "mesure.csv",
          title: "Essai de recherche données",
          content: "colonne,valeur\nmesure,4",
          category: "sources",
        },
      ],
    },
  });
  await page.request.post("/api/admin/publish", { headers, data: {} });
  await login(page);
  await page.goto(
    `/documents?folder=${encodeURIComponent(folder)}&format=md&sort=size&q=Essai`,
  );
  await expect(page.locator(".document-card")).toHaveCount(1);
  await expect(
    page.getByRole("combobox", { name: "Dossier", exact: true }),
  ).toHaveValue(folder.normalize("NFC"));
  await expect(
    page.getByRole("combobox", { name: "Format", exact: true }),
  ).toHaveValue("md");
  await page.reload();
  await expect(page.locator(".document-card")).toHaveCount(1);
  const input = page.getByRole("textbox", {
    name: "Rechercher dans les documents",
  });
  await input.fill("recherche");
  await expect(page).toHaveURL(/q=recherche/);
  await expect(input).toBeFocused();
  await input.pressSequentially(" documentaire");
  await expect(page).toHaveURL(/q=recherche\+documentaire/);
  await expect(input).toBeFocused();
  await page
    .getByRole("combobox", { name: "Format", exact: true })
    .selectOption("csv");
  await expect(page).toHaveURL(/format=csv/);
  await page.goBack();
  await expect(
    page.getByRole("combobox", { name: "Format", exact: true }),
  ).toHaveValue("md");
  await expect(page.locator(".document-card")).toHaveCount(1);
  await input.fill("saisie non envoyée");
  await page
    .getByRole("button", { name: "Réinitialiser", exact: true })
    .click();
  await expect(page).toHaveURL(/\/documents$/);
  await page.waitForTimeout(400);
  await expect(page).toHaveURL(/\/documents$/);
  await expect(input).toHaveValue("");
  await page.setViewportSize({ width: 390, height: 844 });
  const filters = page.getByRole("button", { name: /Filtres et tri/ });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("combobox", { name: "Dossier", exact: true }),
  ).not.toBeVisible();
  await filters.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("combobox", { name: "Dossier", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Catégorie", exact: true })
    .selectOption("travaux");
  await expect(page).toHaveURL(/category=travaux/);
  // The URL updates before Next finishes streaming the new page metadata.
  await expect(page).toHaveTitle("Cahier de corpus");
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
});
test("corpus sections, highlights, neighboring pieces and linked references keep their snapshot on mobile and desktop", async ({
  page,
  fixtures,
}) => {
  const path = "Sources/étude.md",
    snapshot = "publication-fixture",
    body =
      "# Étude\n\nUne comparaison décisive.\n\n## Preuve\n\nTexte de preuve.\n\n## Preuve\n\nDeuxième preuve.\n\n[Protocole](protocole.md)" +
      Array.from(
        { length: 152 },
        (_, i) => `\n\n## Comparaison ${i + 1}\n\nObservation documentaire.`,
      ).join("");
  const info = {
    path,
    snapshot,
    version: 7,
    bytes: body.length,
    mime: "text/markdown",
    history: [{ snapshot, path, version: 7 }],
    neighbors: { previous: "Sources/a.md", next: "Sources/z.md" },
  };
  await fixtures([
    {
      path: "/api/corpus/file?path=Sources%2Fprotocole.md",
      prefix: true,
      status: 404,
      json: { error: "Fichier absent de cette publication du corpus." },
    },
    {
      path: `/api/corpus/file?${new URLSearchParams({ path, snapshot, mode: "text" })}`,
      json: { body },
    },
    { path: "/api/corpus/file?", prefix: true, json: info },
    {
      path: "/api/corpus/relations?",
      prefix: true,
      json: {
        snapshot,
        analyzed: true,
        partial: false,
        incomingPartial: true,
        outgoing: [
          {
            path: "Sources/protocole.md",
            fragment: "",
            href: `/corpus?path=Sources%2Fprotocole.md&snapshot=${snapshot}`,
            state: "missing",
          },
          ...Array.from({ length: 24 }, (_, i) => ({
            path: `Sources/reference_${i + 1}.md`,
            fragment: "",
            href: `/corpus?path=Sources%2Freference_${i + 1}.md&snapshot=${snapshot}`,
            state: "available",
          })),
        ],
        incoming: [
          {
            path: "audit.md",
            href: `/corpus?path=audit.md&snapshot=${snapshot}`,
          },
        ],
      },
    },
    {
      path: "/api/corpus/locate?",
      prefix: true,
      json: {
        matches: [
          { archivePath: "Sources/officielle.zip", member: "protocole.md" },
        ],
        unreadable: 0,
        nextOffset: null,
      },
    },
  ]);
  await login(page);
  const url = `/corpus?${new URLSearchParams({ path, snapshot, highlight: "decisive" })}`;
  for (const width of [320, 390, 768, 844, 1280, 1920]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 900 });
    await page.goto(url);
    await expect(page.locator("article mark")).toHaveText("décisive");
    await page.locator(".reading-outline > summary").click();
    const toc = page.getByRole("navigation", { name: "Sommaire du document" });
    await expect(
      toc.getByRole("link", { name: "Preuve", exact: true }),
    ).toHaveCount(2);
    await expect(
      toc.getByRole("link", { name: "Preuve", exact: true }).nth(1),
    ).toHaveAttribute(
      "href",
      `/corpus?path=Sources%2F%C3%A9tude.md&snapshot=${snapshot}&fragment=preuve-1`,
    );
    await toc.getByRole("link", { name: "Preuve", exact: true }).nth(1).click();
    await expect(page).toHaveURL(/fragment=preuve-1/);
    await page.reload();
    await expect(page.locator("#preuve-1")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Pièce suivante →" }),
    ).toHaveAttribute(
      "href",
      `/corpus?path=Sources%2Fz.md&snapshot=${snapshot}`,
    );
    await page.locator(".related-documents > summary").click();
    await expect(
      page.getByText("Absent de cet instantané · vérifier les ZIP"),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Mentions/ }).click();
    await expect(
      page.getByRole("link", { name: "audit.md", exact: true }),
    ).toHaveAttribute("href", `/corpus?path=audit.md&snapshot=${snapshot}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.locator(".reading-outline > summary").click();
  await page
    .getByRole("textbox", { name: "Filtrer le sommaire" })
    .fill("Comparaison 152");
  await expect(
    page
      .getByRole("navigation", { name: "Sommaire du document" })
      .getByRole("link"),
  ).toHaveCount(1);
  await page.getByRole("button", { name: /^Références/ }).click();
  await expect(page.locator(".relation-list li")).toHaveCount(12);
  await page
    .getByRole("textbox", { name: "Filtrer les documents liés" })
    .fill("reference_24");
  await expect(page.locator(".relation-list li")).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Sources/reference_24.md", exact: true }),
  ).toHaveAttribute(
    "href",
    `/corpus?path=Sources%2Freference_24.md&snapshot=${snapshot}`,
  );
  await page
    .getByRole("textbox", { name: "Filtrer les documents liés" })
    .fill("");
  await page.getByRole("button", { name: /Afficher plus de liens/ }).click();
  await expect(page.locator(".relation-list li")).toHaveCount(24);
  await page
    .getByRole("link", { name: "Sources/protocole.md", exact: true })
    .click();
  await expect(
    page.getByText("Pièce présente dans une archive :"),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Sources/officielle.zip → protocole.md" }),
  ).toHaveAttribute(
    "href",
    `/corpus?path=Sources%2Fofficielle.zip&snapshot=${snapshot}&member=protocole.md`,
  );
});

test("administration omits the corpus storage panel even when the API reports storage", async ({
  page,
  fixtures,
}) => {
  await fixtures([
    {
      path: "/api/admin/status",
      json: {
        pending: 0,
        corpusAvailable: true,
        corpusPending: null,
        documents: [],
        librarySyncError: null,
        corpusStorage: {
          fileBytes: 512,
          fileLimit: 1024,
          storedBytes: 512,
          reservedBytes: 0,
          freeBytes: 512,
          recoverableBytes: 0,
          protectedBytes: 512,
          lastPrune: null,
          totalPruned: { contents: 0, bytes: 0 },
          cleanup: {
            state: "idle",
            deficitBytes: 0,
            targetDeficitBytes: 0,
            retryAt: null,
            quotaCode: null,
          },
        },
      },
    },
  ]);
  await page.request.post("/api/session", {
    data: { token: process.env.E2E_ADMIN_TOKEN },
  });
  await page.goto("/administration");
  await expect(
    page.getByText("Tout est publié. Aucun lot en attente."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Stockage du corpus" }),
  ).toHaveCount(0);
});

test("administration distinguishes a scheduled budget pause from a manual pause", async ({
  page,
  fixtures,
}) => {
  const index = {
    enabled: true,
    snapshot: "fixture",
    cursor: 168,
    total: 6278,
    indexed: 168,
    partial: 31,
    bytes: 9826376,
    paused: "daily-budget",
    day: "2026-10-25",
    reads: 122749,
    writes: 701,
    complete: false,
    limits: {
      fileBytes: 262144,
      textBytes: 402653184,
      dailyReads: 100000,
      dailyWrites: 20000,
    },
  };
  await fixtures([
    { path: "/api/search-index", json: index },
    {
      path: "/api/admin/status",
      json: {
        pending: 0,
        corpusAvailable: true,
        corpusPending: null,
        documents: [],
        librarySyncError: null,
      },
    },
  ]);
  await page.request.post("/api/session", {
    data: { token: process.env.E2E_ADMIN_TOKEN },
  });
  await page.goto("/administration");
  await expect(
    page.getByText("Reprise programmée", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".index-state")).toContainText(
    "26 oct. à 01:01 (Paris)",
  );
  await expect(
    page.getByRole("button", { name: "Suspendre la reprise", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Publier le corpus maintenant" }),
  ).toBeDisabled();
  await page.locator(".index-budget > summary").focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Lectures aujourd’hui", { exact: true }),
  ).toBeVisible();
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  for (const width of [320, 390, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await fixtures([
    {
      path: "/api/search-index",
      json: { ...index, enabled: false, paused: "" },
    },
  ]);
  await page.reload();
  await expect(page.getByText("En pause", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reprendre l’indexation", exact: true }),
  ).toBeVisible();
  const mutations = [];
  await page.route("**/api/admin/search-index", async (route) => {
    mutations.push(route.request().postDataJSON());
    await route.fulfill({ json: { ...index, enabled: true } });
  });
  await page
    .getByRole("button", { name: "Reprendre l’indexation", exact: true })
    .click();
  await expect.poll(() => mutations).toEqual([{ action: "enable" }]);
  await fixtures([
    {
      path: "/api/search-index",
      json: {
        ...index,
        mode: "ingest",
        complete: true,
        paused: "",
        limits: { fileBytes: 262144 },
      },
    },
  ]);
  await page.reload();
  await expect(
    page.getByText("Traitement terminé", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".index-budget")).toHaveCount(0);
  await expect(page.locator(".index-admin .maintenance-actions")).toHaveCount(
    0,
  );
});
