import { test, expect } from "../helpers/browser-fixtures.mjs";

async function login(page) {
  await page.goto("/");
  await page.getByLabel("Clé d’accès").fill(process.env.E2E_VIEWER_TOKEN);
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
}

async function noPageOverflow(page) {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
}

test("long corpus names and wide Markdown tables remain usable at small widths", async ({
  page,
  fixtures,
}) => {
  const filename = `audit_${"fichiers_lettre_maria_".repeat(5)}20261025.md`;
  const path = `Notes_et_traces/Traces_documentaires/${filename}`;
  const body = `# Pièces contrôlées\n\n| Page imprimée | Fichier | Identité | Octets | SHA-256 |\n| --- | --- | --- | --- | --- |\n| 419 | ${filename} | libfile_1234567890abcdef1234567890abcdef | 491602 | ${"a".repeat(64)} |`;
  await fixtures([
    {
      path: "/api/document-catalog?",
      prefix: true,
      json: {
        total: 1,
        corpus: true,
        documents: [
          {
            id: "responsive",
            title: "Audit des fichiers",
            category: "sources",
            excerpt: path,
            filename,
            path,
            href: `/corpus?path=${encodeURIComponent(path)}`,
            version: 1,
            source_date: null,
            imported_at: "2026-10-25T09:00:00Z",
            bytes: 1024,
          },
        ],
      },
    },
    {
      path: `/api/corpus/file?${new URLSearchParams({ path, snapshot: "fixture", mode: "text" })}`,
      json: { body },
    },
    {
      path: "/api/corpus/file?",
      prefix: true,
      json: {
        path,
        snapshot: "fixture",
        version: 1,
        bytes: 1024,
        mime: "text/markdown",
        history: [],
      },
    },
  ]);
  await login(page);
  for (const width of [320, 390, 768, 844, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/documents");
    await expect(page).toHaveURL("http://127.0.0.1:3100/documents");
    await expect(page.locator(".document-card")).toBeVisible();
    await noPageOverflow(page);
    if (width <= 980) {
      expect(
        await page
          .getByRole("textbox", { name: "Rechercher dans les documents" })
          .evaluate((e) => parseFloat(getComputedStyle(e).fontSize)),
      ).toBeGreaterThanOrEqual(16);
    }
    await page.locator(".document-card").click();
    await expect(page.locator(".corpus-title")).toHaveText(filename);
    await expect(
      page.getByRole("cell", { name: "491602", exact: true }),
    ).toBeVisible();
    await noPageOverflow(page);
    if (width <= 390) {
      const region = page.getByRole("region", {
        name: "Tableau défilant horizontalement",
      });
      await expect(region).toBeVisible();
      await expect(
        page.getByText("Faites défiler le tableau horizontalement", {
          exact: false,
        }),
      ).toBeVisible();
      const cellWidth = await page
        .getByRole("cell", { name: "491602", exact: true })
        .evaluate((e) => e.getBoundingClientRect().width);
      expect(cellWidth).toBeGreaterThanOrEqual(112);
      await region.focus();
      await page.keyboard.press("ArrowRight");
      await expect
        .poll(() => region.evaluate((e) => e.scrollLeft))
        .toBeGreaterThan(0);
      await noPageOverflow(page);
    }
  }
  // Resizing must remove the keyboard stop and hint once every column fits.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(
    page.getByRole("region", { name: "Tableau défilant horizontalement" }),
  ).toHaveCount(0);
  await expect(page.locator(".table-scroll-hint")).toHaveCount(0);
});

test("compact navigation exposes every link in portrait and landscape and restores keyboard focus", async ({
  page,
}) => {
  await login(page);
  for (const [width, height] of [
    [320, 740],
    [390, 844],
    [768, 1024],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/#/");
    await expect(page).toHaveURL("http://127.0.0.1:3100/");
    const toggle = page.getByRole("button", { name: "Menu", exact: true });
    await toggle.click();
    const close = page.getByRole("button", { name: "Fermer", exact: true });
    await expect(close).toHaveAttribute("aria-expanded", "true");
    const links = page
      .getByRole("navigation", { name: "Navigation principale" })
      .getByRole("link");
    await expect(links).toHaveCount(5);
    for (const link of await links.all()) {
      await expect(link).toBeVisible();
      expect(
        await link.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return (
            r.left >= 0 &&
            r.right <= innerWidth &&
            r.top >= 0 &&
            r.bottom <= innerHeight
          );
        }),
      ).toBe(true);
    }
    await noPageOverflow(page);
    await page.getByRole("link", { name: "Le journal", exact: true }).focus();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await page.getByRole("link", { name: "Le journal", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Le journal", exact: true }),
    ).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#main")).toBeFocused();
    for (const control of [
      page.getByRole("link", { name: "Administration", exact: true }),
      page.getByRole("button", { name: "Fermer la session" }),
    ]) {
      const box = await control.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  }
  await page.setViewportSize({ width: 1280, height: 390 });
  await expect(
    page.getByRole("button", { name: "Menu", exact: true }),
  ).not.toBeVisible();
  const administration = page
    .locator(".sidebar")
    .getByRole("link", { name: "Gérer les archives" });
  await administration.scrollIntoViewIfNeeded();
  const box = await administration.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(390);
  expect(
    await page.locator(".sidebar").evaluate((e) => e.scrollTop),
  ).toBeGreaterThan(0);
});

test("all main routes fit the 320–1920 px matrix including landscape", async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);
  const issues = [];
  for (const [width, height] of [
    [320, 740],
    [360, 800],
    [375, 812],
    [390, 844],
    [414, 896],
    [600, 960],
    [768, 1024],
    [820, 1180],
    [980, 800],
    [1024, 768],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
    [844, 390],
    [1280, 390],
  ]) {
    await page.setViewportSize({ width, height });
    for (const route of [
      "/",
      "/documents",
      "/corpus",
      "/historique",
      "/journal",
      "/administration",
    ]) {
      await page.goto(route);
      await expect(page.locator("#main")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      if (overflow > 0) issues.push({ width, height, route, overflow });
    }
  }
  expect(issues).toEqual([]);
});
