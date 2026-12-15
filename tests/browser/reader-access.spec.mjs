import { test, expect } from "../helpers/browser-fixtures.mjs";
import AxeBuilder from "@axe-core/playwright";

test("administrators prepare Google and individual key access; readers stay read-only and lose access after revocation", async ({
  page,
  browser,
}) => {
  await page.goto("/administration");
  await page.getByLabel("Clé d’accès").fill(process.env.E2E_ADMIN_TOKEN);
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  const panel = page.getByRole("region", { name: "Accès en consultation" });
  const summary = panel.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByLabel("Adresse Google")).toBeVisible();
  const email = `lecteur.essai.${Date.now()}@example.com`;
  await panel.getByLabel("Adresse Google").fill(email);
  await panel.getByRole("button", { name: "Autoriser le compte" }).click();
  await expect(
    panel.getByRole("listitem").filter({ hasText: email }),
  ).toContainText("Jamais utilisé");
  const label = `Consultation Camille ${Date.now()}`;
  await panel.getByLabel("Nom de la clé").fill(label);
  await panel.getByRole("button", { name: "Créer une clé" }).click();
  const field = panel.getByLabel("Nouvelle clé de consultation");
  await expect(field).toBeVisible();
  const key = await field.inputValue();
  expect(key).toMatch(/^cahier_read_/);
  await expect(
    panel.getByRole("button", { name: "Créer une clé" }),
  ).toBeDisabled();
  for (const width of [320, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(
    (await new AxeBuilder({ page }).include(".reader-access-panel").analyze())
      .violations,
  ).toEqual([]);
  await panel.getByRole("button", { name: "J’ai conservé la clé" }).click();
  await expect(field).toHaveCount(0);
  await page.reload();
  await expect(panel.locator("summary")).toBeVisible();
  expect(await page.content()).not.toContain(key);
  await panel.locator("summary").click();
  const readerContext = await browser.newContext({
    baseURL: "http://127.0.0.1:3100",
  });
  try {
    const readerPage = await readerContext.newPage();
    await readerPage.goto("/documents");
    await readerPage.getByLabel("Clé d’accès").fill(key);
    await readerPage.getByRole("button", { name: "Accéder au carnet" }).click();
    await expect(
      readerPage.getByRole("heading", { name: "Les documents", exact: true }),
    ).toBeVisible();
    expect(
      (await readerContext.request.get("/api/admin/readers")).status(),
    ).toBe(401);
    await panel
      .getByRole("button", { name: `Révoquer ${label}`, exact: true })
      .click();
    await panel.getByRole("button", { name: "Annuler", exact: true }).click();
    expect(
      (await (await readerContext.request.get("/api/access")).json()).role,
    ).toBe("reader");
    await panel
      .getByRole("button", { name: `Révoquer ${label}`, exact: true })
      .click();
    await panel
      .getByRole("button", { name: "Confirmer la révocation" })
      .click();
    await expect(
      panel.getByRole("listitem").filter({ hasText: label }),
    ).toContainText("Révoqué");
    expect(
      (await (await readerContext.request.get("/api/access")).json()).allowed,
    ).toBe(false);
    await readerPage.reload();
    await expect(readerPage.getByLabel("Clé d’accès")).toBeVisible();
    await expect(
      readerPage.getByRole("heading", { name: "Les documents", exact: true }),
    ).toHaveCount(0);
  } finally {
    await readerContext.close();
  }
  await panel
    .getByRole("button", { name: `Révoquer ${email}`, exact: true })
    .click();
  await panel.getByRole("button", { name: "Confirmer la révocation" }).click();
  await expect(
    panel.getByRole("listitem").filter({ hasText: email }),
  ).toContainText("Révoqué");
});
