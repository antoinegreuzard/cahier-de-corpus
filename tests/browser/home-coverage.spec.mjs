import { test, expect } from "../helpers/browser-fixtures.mjs";
import AxeBuilder from "@axe-core/playwright";

test("administrators choose and reorder home documents; readers see the saved publication after reload", async ({
  page,
}) => {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: ["A", "B", "C", "D"].map((name) => ({
        sourceKey: `home-test/${name}.md`,
        filename: `${name}.md`,
        title: `Accueil essai ${name}`,
        content: `# Référence ${name}`,
      })),
    },
  });
  await page.request.post("/api/admin/publish", { headers, data: {} });
  const before = await (
    await page.request.get("/api/admin/home-documents", { headers })
  ).json();
  try {
    await page.request.post("/api/admin/home-documents", {
      headers,
      data: { ids: [] },
    });
    await page.request.post("/api/session", {
      data: { token: process.env.E2E_ADMIN_TOKEN },
    });
    await page.goto("/administration");
    const panel = page.getByRole("region", { name: "Documents de l’accueil" });
    await panel.locator("summary").focus();
    await page.keyboard.press("Enter");
    await panel
      .getByRole("textbox", { name: "Rechercher un document publié" })
      .fill("Accueil essai");
    await panel
      .getByRole("button", { name: "Rechercher", exact: true })
      .click();
    for (const name of ["D", "B", "A"])
      await panel
        .getByRole("button", {
          name: `Ajouter Accueil essai ${name} à l’accueil`,
        })
        .click();
    await expect(
      panel.getByRole("button", {
        name: "Ajouter Accueil essai C à l’accueil",
      }),
    ).toBeDisabled();
    await panel.getByRole("button", { name: "Monter Accueil essai A" }).click();
    await panel
      .getByRole("button", { name: "Enregistrer la sélection" })
      .click();
    await expect(
      panel
        .getByRole("status")
        .filter({ hasText: "sélection est enregistrée" }),
    ).toBeVisible();
    for (const width of [320, 390, 768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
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
    await page.request.delete("/api/session");
    await page.request.post("/api/session", {
      data: { token: process.env.E2E_VIEWER_TOKEN },
    });
    await page.goto("/");
    await expect(page.locator(".document-card")).toContainText([
      "Accueil essai D",
      "Accueil essai A",
      "Accueil essai B",
    ]);
    await page.reload();
    await expect(page.locator(".document-card")).toContainText([
      "Accueil essai D",
      "Accueil essai A",
      "Accueil essai B",
    ]);
    expect((await page.request.get("/api/admin/home-documents")).status()).toBe(
      401,
    );
  } finally {
    await page.request.post("/api/admin/home-documents", {
      headers,
      data: { ids: before.selection.map((d) => d.id) },
    });
  }
});

test("finished indexing presents partial coverage separately and explains duplicate contents accessibly", async ({
  page,
  fixtures,
}) => {
  const index = {
    enabled: true,
    snapshot: "fixture",
    snapshotCurrent: true,
    cleanupPending: false,
    cursor: 3,
    total: 3,
    indexed: 2,
    partial: 1,
    bytes: 100,
    paused: "",
    day: "2026-10-27",
    reads: 10,
    writes: 10,
    complete: true,
    limits: {
      fileBytes: 262144,
      textBytes: 402653184,
      dailyReads: 100000,
      dailyWrites: 20000,
    },
  };
  await fixtures([{ path: "/api/search-index", json: index }]);
  await page.request.post("/api/session", {
    data: { token: process.env.E2E_ADMIN_TOKEN },
  });
  await page.goto("/administration");
  const panel = page.getByRole("region", { name: "Recherche dans les textes" });
  await expect(
    panel.getByText("Traitement terminé", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText("Couverture partielle", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByRole("progressbar")).toHaveAttribute("value", "3");
  await panel.getByText("Comprendre la couverture", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    panel.getByText(/2 contenus distincts dans l’index/),
  ).toBeVisible();
  await expect(
    panel.getByText(
      /Terminer ou reprendre le traitement ne lève pas ces limites/,
    ),
  ).toBeVisible();
  await expect(panel.getByText(/Les résultats s’enrichissent/)).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
});
