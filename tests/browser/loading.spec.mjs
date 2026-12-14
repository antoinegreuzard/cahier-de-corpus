import { test, expect } from "../helpers/browser-fixtures.mjs";
import { writeFile } from "node:fs/promises";

test("loading stays in the menu status slot and document arrow; the logo never gains a spinner", async ({
  page,
  fixtures,
}, testInfo) => {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: [
        {
          sourceKey: "loading-feedback.md",
          filename: "loading-feedback.md",
          title: "Document pour vérifier le chargement",
          content: "# Lecture\n\nUn document de test.",
        },
      ],
    },
  });
  await page.request.post("/api/admin/publish", { headers, data: {} });
  await page.request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 1280]) {
    await fixtures([]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/documents");
    const card = page
      .locator(".document-card")
      .filter({ hasText: "Document pour vérifier le chargement" });
    await card.hover();
    const before = await card.boundingBox();
    await fixtures([{ path: "/api/page-data?", prefix: true, delay: 1800 }]);
    await card.click();
    const spinner = card.getByRole("status", { name: "Chargement de la page" });
    await expect(spinner).toBeVisible();
    const during = await card.boundingBox(),
      icon = await spinner.boundingBox();
    expect(Math.abs(during.height - before.height)).toBeLessThan(1);
    expect(Math.abs(during.width - before.width)).toBeLessThan(1);
    expect(icon.x).toBeGreaterThan(during.x);
    expect(icon.x + icon.width).toBeLessThan(during.x + during.width);
    expect(icon.y).toBeGreaterThan(during.y);
    expect(icon.y + icon.height).toBeLessThan(during.y + during.height);
    await expect(card.locator(":scope > .link-progress")).toHaveCount(0);
    await expect(spinner.locator("span")).toHaveCSS("animation-name", "none");
    await page.screenshot({
      path: testInfo.outputPath(`card-pending-${width}.png`),
    });
    await expect(page).toHaveURL(/\/documents\/[^/]+$/);
    await expect(page.locator("main h1").first()).toHaveText(
      "Document pour vérifier le chargement",
    );
    const brand = page.locator(".brand"),
      brandBefore = await brand.boundingBox();
    await brand.click();
    await expect(brand.locator(".link-progress")).toHaveCount(0);
    const brandDuring = await brand.boundingBox();
    expect(brandDuring.width).toBe(brandBefore.width);
    expect(brandDuring.height).toBe(brandBefore.height);
    await expect(page).toHaveURL("http://127.0.0.1:3100/");
    const toggle = page.getByRole("button", { name: "Menu", exact: true });
    if (await toggle.isVisible()) await toggle.click();
    const nav = page.getByRole("navigation", { name: "Navigation principale" });
    const active = nav.locator('[aria-current="page"]');
    const dotBox = await active.locator(".nav-dot").boundingBox(),
      activeBox = await active.boundingBox();
    const link = nav.locator('a[href="/documents"]');
    const linkBefore = await link.boundingBox();
    await link.click();
    const progress = link.getByRole("status", {
      name: "Chargement de la page",
    });
    await expect(progress).toBeVisible();
    const progressBox = await progress.boundingBox(),
      linkDuring = await link.boundingBox();
    const dotInset =
      activeBox.x + activeBox.width - (dotBox.x + dotBox.width / 2);
    const spinnerInset =
      linkDuring.x + linkDuring.width - (progressBox.x + progressBox.width / 2);
    expect(Math.abs(dotInset - spinnerInset)).toBeLessThan(1);
    expect(linkDuring.height).toBe(linkBefore.height);
    expect(linkDuring.width).toBe(linkBefore.width);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`menu-pending-${width}.png`),
    });
    await expect(page).toHaveURL(/\/documents$/);
    await expect(page.locator("main h1")).toHaveText("Les documents");
    if (width === 320)
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
  }
  await fixtures([]);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/documents");
  const sidebar = page.locator(".sidebar");
  const lastLink = sidebar.getByRole("link", { name: "Gérer les archives" });
  await lastLink.focus();
  const lastBox = await lastLink.boundingBox();
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(600);
  await expect(lastLink).toBeFocused();
  await sidebar.screenshot({ path: testInfo.outputPath("menu-laptop.png") });
});

test("GitHub sign-in signals the pending native navigation immediately and resets on return", async ({
  page,
  fixtures,
}, testInfo) => {
  const access = await (await page.request.get("/api/access")).json();
  await fixtures([
    {
      path: "/api/page-data?",
      prefix: true,
      json: {
        access: {
          ...access,
          allowed: false,
          role: null,
          providers: ["github", "google"],
        },
        seeds: {},
      },
    },
  ]);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  let starts = 0;
  await page.route("**/api/auth/github/start", async (route) => {
    starts++;
    await hold;
    await route.fulfill({
      contentType: "text/html",
      body: "<h1>Fournisseur de test</h1>",
    });
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const snapshots = [];
    await page.exposeFunction("captureLogin", (state) => snapshots.push(state));
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const github = document.querySelector(
          '[href="/api/auth/github/start"]',
        );
        if (github?.getAttribute("aria-busy") !== "true") return;
        observer.disconnect();
        const blocked = ["google", "github"].map(
          (provider) =>
            !document
              .querySelector('[href="/api/auth/' + provider + '/start"]')
              .dispatchEvent(
                new MouseEvent("click", { bubbles: true, cancelable: true }),
              ),
        );
        window.captureLogin({
          status: document.querySelector(".login-status")?.textContent,
          label: github.textContent,
          busy: github.getAttribute("aria-busy"),
          spinnerWidth: github
            .querySelector(".link-progress")
            .getBoundingClientRect().width,
          fits: document.documentElement.scrollWidth <= innerWidth,
          blocked,
        });
      });
      observer.observe(document.querySelector(".login-panel"), {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
      });
    });
    const github = page.getByRole("link", { name: "Continuer avec GitHub" });
    await expect(github).toHaveAttribute("href", "/api/auth/github/start");
    await github.focus();
    await github.press("Enter", { noWaitAfter: true });
    // Observe before the browser leaves the document: native navigation makes
    // subsequent Playwright locator actions wait for the provider response.
    await expect.poll(() => snapshots.length).toBe(1);
    expect(snapshots[0]).toMatchObject({
      status: "Connexion avec GitHub en cours…",
      label: "Connexion avec GitHub…",
      busy: "true",
      fits: true,
      blocked: [true, true],
    });
    expect(snapshots[0].spinnerWidth).toBeGreaterThan(0);
    await expect.poll(() => starts).toBe(1);
    const cdp = await page.context().newCDPSession(page);
    const screenshot = await cdp.send("Page.captureScreenshot");
    await writeFile(
      testInfo.outputPath("github-pending.png"),
      Buffer.from(screenshot.data, "base64"),
    );
    release();
    await expect(
      page.getByRole("heading", { name: "Fournisseur de test" }),
    ).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole("link", { name: "Continuer avec GitHub" }),
    ).toBeVisible();
    await expect(page.locator(".login-panel [aria-busy=true]")).toHaveCount(0);
  } finally {
    release();
  }
});
