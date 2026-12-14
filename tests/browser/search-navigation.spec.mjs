import { test, expect } from "../helpers/browser-fixtures.mjs";

async function prepare(page) {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  const imported = await page.request.post("/api/admin/import", {
    headers,
    data: {
      documents: [
        {
          sourceKey: "search-navigation.md",
          filename: "search-navigation.md",
          title: "Document navigation différée",
          content: "# Lecture\n\nLa navigation choisie reste ouverte.",
        },
      ],
    },
  });
  expect(imported.ok()).toBe(true);
  expect(
    (await page.request.post("/api/admin/publish", { headers, data: {} })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post("/api/session", {
        data: { token: process.env.E2E_VIEWER_TOKEN },
      })
    ).ok(),
  ).toBe(true);
}

for (const source of ["documents", "corpus"]) {
  test(`${source}: pending search cannot replace a chosen page while its response is delayed`, async ({
    page,
  }) => {
    await prepare(page);
    await page.goto(`/${source}`);
    const input =
      source === "documents"
        ? page.getByRole("textbox", { name: "Rechercher dans les documents" })
        : page.getByRole("searchbox", { name: "Rechercher dans ce dossier" });
    const link =
      source === "documents"
        ? page
            .locator(".document-card")
            .filter({ hasText: "Document navigation différée" })
        : page
            .getByRole("navigation", { name: "Navigation principale" })
            .getByRole("link", { name: "Le journal", exact: true });
    await expect(input).toBeVisible();
    await expect(link).toBeVisible();
    const destination = await link.getAttribute("href");
    // Keep the old page mounted beyond the debounce window, without relying
    // on runner speed to click within 250 ms of typing.
    await page.clock.install({ time: new Date("2026-10-26T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-10-26T12:00:01Z"));
    let release, started;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const requested = new Promise((resolve) => {
      started = resolve;
    });
    const staleSearches = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname === `/${source}` &&
        url.searchParams.get("q") === "navigation"
      )
        staleSearches.push(request.url());
    });
    await page.route(
      (url) => url.pathname === destination,
      async (route) => {
        started();
        await held;
        await route.continue();
      },
    );
    try {
      await input.fill("navigation");
      await link.focus();
      await link.press("Enter");
      await requested;
      await page.clock.runFor(500);
    } finally {
      release();
      await page.clock.resume();
    }
    await expect(page).toHaveURL(
      new URL(destination, "http://127.0.0.1:3100").href,
    );
    await expect(page.locator("main h1").first()).toHaveText(
      source === "documents" ? "Document navigation différée" : "Le journal",
    );
    expect(staleSearches).toEqual([]);
  });
}

test("opening a result in another tab keeps the current search", async ({
  page,
}) => {
  await prepare(page);
  await page.goto("/documents");
  const link = page
    .locator(".document-card")
    .filter({ hasText: "Document navigation différée" });
  await expect(link).toBeVisible();
  await page.clock.install({ time: new Date("2026-10-26T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-10-26T12:00:01Z"));
  await page
    .getByRole("textbox", { name: "Rechercher dans les documents" })
    .fill("navigation");
  const popupPromise = page.context().waitForEvent("page");
  await link.click({ modifiers: ["ControlOrMeta"] });
  await page.clock.runFor(500);
  await page.clock.resume();
  const popup = await popupPromise;
  try {
    await expect(page).toHaveURL(/\/documents\?q=navigation$/);
    await expect(popup).toHaveURL(/\/documents\/[^/?]+$/);
  } finally {
    await popup.close();
  }
});
