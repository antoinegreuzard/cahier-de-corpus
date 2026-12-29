import { test, expect } from "../helpers/browser-fixtures.mjs";

const auth = () => ({ authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` });
const checking = "Vérification de votre session…";

async function login(page, token = process.env.E2E_ADMIN_TOKEN) {
  const response = await page.request.post("/api/session", { data: { token } });
  expect(response.ok()).toBe(true);
}
const returnToTab = (page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
function countLoads(page) {
  const loads = { count: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loads.count++;
  });
  return loads;
}
const delayedAccess = (options) => ({
  path: "/api/access",
  json: { allowed: true, role: "admin", demo: false },
  delay: 600,
  ...options,
});

test("a note, a new reader key and the reading position survive a session check", async ({
  page,
  fixtures,
}) => {
  await login(page);
  await page.goto("/administration");
  const panel = page.getByRole("region", { name: "Accès en consultation" });
  await panel.locator("summary").click();
  await panel.getByLabel("Nom de la clé").fill(`Retour d’onglet ${Date.now()}`);
  await panel.getByRole("button", { name: "Créer une clé" }).click();
  const key = panel.getByLabel("Nouvelle clé de consultation");
  await expect(key).toHaveValue(/^cahier_read_/);
  const value = await key.inputValue();
  const title = page.getByLabel("Titre", { exact: true });
  const content = page.getByLabel("Contenu · Markdown accepté");
  await title.fill("Note en cours");
  await content.fill("Premier paragraphe non enregistré.");
  const position = await page.evaluate(() => scrollY);
  expect(position).toBeGreaterThan(0);
  const loads = countLoads(page);

  await fixtures([delayedAccess()]);
  await returnToTab(page);
  await expect(page.getByRole("status")).toHaveText(checking);
  // Still concealed, and out of reach of the keyboard.
  await expect(title).toBeHidden();
  await expect(key).toBeHidden();
  await page.keyboard.press("Tab");
  await page.keyboard.type("perdu");
  await expect(page.getByText(checking)).toHaveCount(0);
  await expect(title).toHaveValue("Note en cours");
  await expect(key).toHaveValue(value);
  expect(await page.evaluate(() => scrollY)).toBe(position);
  await expect(content).toBeFocused();
  await page.keyboard.type(" Suite.");
  await expect(content).toHaveValue(
    "Premier paragraphe non enregistré. Suite.",
  );

  // The same holds when the service is unavailable, then answers again.
  await fixtures([delayedAccess({ status: 503, delay: 0 })]);
  await returnToTab(page);
  await expect(page.locator("main").getByRole("alert")).toHaveText(
    "La vérification est momentanément indisponible.",
  );
  await expect(title).toBeHidden();
  await fixtures([]);
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(title).toHaveValue("Note en cours");
  await expect(key).toHaveValue(value);
  expect(loads.count).toBe(0);
});

test("a refused session check discards the page", async ({ page }) => {
  await login(page);
  await page.goto("/administration");
  await page.getByLabel("Titre", { exact: true }).fill("Note confidentielle");
  await page.context().clearCookies();
  const loads = countLoads(page);
  await returnToTab(page);
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  await expect(page.getByLabel("Titre", { exact: true })).toHaveCount(0);
  expect(loads.count).toBe(1);
});

test("a navigation that ends during a session check does not leave a blank page", async ({
  page,
  fixtures,
}) => {
  await login(page);
  await page.goto("/");
  await fixtures([
    { path: "/api/page-data?", prefix: true, delay: 500 },
    delayedAccess({ delay: 1500 }),
  ]);
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await returnToTab(page);
  await expect(page).toHaveURL(/\/documents$/);
  await expect(
    page.getByRole("heading", { name: "Les documents", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(checking)).toHaveCount(0);
});

async function openSections(page) {
  const filler = "Un paragraphe de remplissage.\n\n".repeat(80);
  const imported = await page.request.post("/api/admin/import", {
    headers: auth(),
    data: {
      documents: [
        {
          sourceKey: "sections-fixture.md",
          filename: "sections-fixture.md",
          title: "Document à sections",
          content: `# Début\n\n${filler}## Méthode détaillée\n\n${filler}`,
        },
      ],
    },
  });
  expect(imported.ok()).toBe(true);
  await page.request.post("/api/admin/publish", { headers: auth(), data: {} });
  await login(page);
  const documents = await (await page.request.get("/api/documents")).json();
  return documents.find((d) => d.source_key === "sections-fixture.md").id;
}

test("section links scroll the document without reloading it", async ({
  page,
}) => {
  const id = await openSections(page);
  await page.goto(`/documents/${id}`);
  const loads = countLoads(page);
  await page.locator(".reading-outline > summary").click();
  const outline = page.getByRole("navigation", {
    name: "Sommaire du document",
  });
  await outline.getByRole("link", { name: "Méthode détaillée" }).click();
  await expect(page).toHaveURL(/#m%C3%A9thode-d%C3%A9taill%C3%A9e$/);
  const heading = page.getByRole("heading", { name: "Méthode détaillée" });
  await expect(heading).toBeInViewport();
  await expect(outline).toBeAttached();
  await expect(page.locator(".reading-outline")).toHaveAttribute("open", "");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
  await expect(heading).not.toBeInViewport();
  await page.goForward();
  await expect(heading).toBeInViewport();
  await expect(page.locator(".reading-outline")).toHaveAttribute("open", "");
  expect(loads.count).toBe(0);

  // Leaving the document, then coming back to it, loads it again.
  await page.getByRole("link", { name: "Le journal", exact: true }).click();
  await expect(page).toHaveURL(/\/journal$/);
  expect(loads.count).toBe(0);
  await page.goBack();
  await expect(heading).toBeInViewport();
  expect(loads.count).toBe(1);
});

test("an open atlas keeps its state and receives no key while it is concealed", async ({
  page,
  fixtures,
}) => {
  const info = {
    path: "atlas.html",
    snapshot: "a".repeat(64),
    version: 1,
    bytes: 2048,
    mime: "text/html",
    history: [],
  };
  let atlasLoads = 0;
  await page.route(/\/api\/corpus\/file\?.*mode=html/, (route) => {
    atlasLoads++;
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Atlas</title><input aria-label=Filtre>",
    });
  });
  const corpus = [{ path: "/api/corpus/file?", prefix: true, json: info }];
  await fixtures(corpus);
  await login(page);
  await page.goto("/corpus?path=atlas.html");
  const filter = page.frameLocator(".corpus-frame").getByLabel("Filtre");
  await filter.fill("strate");
  await fixtures([...corpus, delayedAccess({ status: 503, delay: 0 })]);
  await returnToTab(page);
  const retry = page.getByRole("button", { name: "Réessayer" });
  await expect(retry).toBeVisible();
  await expect(page.locator(".corpus-frame")).toBeHidden();
  await page.keyboard.type("perdu");
  await fixtures(corpus);
  await retry.click();
  await expect(filter).toHaveValue("strate");
  expect(atlasLoads).toBe(1);
});

test("a late answer does not reveal a page that is being left", async ({
  page,
  fixtures,
}) => {
  await login(page);
  await page.goto("/administration");
  const title = page.getByLabel("Titre", { exact: true });
  await title.fill("Note confidentielle");
  await fixtures([
    { path: "/api/page-data?", prefix: true, delay: 2000 },
    delayedAccess(),
  ]);
  const loads = countLoads(page);
  await page.evaluate(() => {
    // Kept in sessionStorage, which outlives the reload.
    const request = window.fetch;
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (args[0] === "/api/access") sessionStorage.setItem("answered", "1");
      return response;
    };
    new MutationObserver(() => {
      if (!document.documentElement.dataset.sessionHidden)
        sessionStorage.setItem("revealed", "1");
    }).observe(document.documentElement, { attributes: true });
    document.dispatchEvent(new Event("visibilitychange"));
    // What this tab receives when another one signs out.
    dispatchEvent(new StorageEvent("storage", { key: "cahier-logout" }));
  });
  await expect(title).toHaveValue("");
  expect(
    await page.evaluate(() => [
      sessionStorage.getItem("answered"),
      sessionStorage.getItem("revealed"),
    ]),
  ).toEqual(["1", null]);
  expect(loads.count).toBe(1);
});

test("the mobile menu still moves the focus to a page opened during a check", async ({
  page,
  fixtures,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await fixtures([
    { path: "/api/page-data?", prefix: true, delay: 500 },
    delayedAccess({ delay: 1500 }),
  ]);
  await page.getByRole("link", { name: "Les documents", exact: true }).click();
  await returnToTab(page);
  await expect(
    page.getByRole("heading", { name: "Les documents", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#main")).toBeFocused();
});

test("a navigation that ends without access during a check still offers a way out", async ({
  page,
  fixtures,
}) => {
  await login(page);
  const open = async (access) => {
    await fixtures([]);
    await page.goto("/");
    await fixtures([
      { path: "/api/page-data?", prefix: true, delay: 500 },
      delayedAccess({ delay: 1500, ...access }),
    ]);
    await page
      .getByRole("link", { name: "Les documents", exact: true })
      .click();
    await returnToTab(page);
    await expect(page.getByText(checking)).toBeVisible();
  };
  await open({ status: 503 });
  await expect(
    page.getByText("Impossible de vérifier votre session."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Réessayer" })).toBeVisible();
  await open({ json: { allowed: false, role: null, demo: false } });
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  await expect(page.getByText(checking)).toHaveCount(0);
});

test("an interrupted reload resumes on the next return to the tab", async ({
  page,
  fixtures,
}) => {
  await login(page);
  await page.goto("/administration");
  const title = page.getByLabel("Titre", { exact: true });
  await title.fill("Note confidentielle");
  await fixtures([{ path: "/api/page-data?", prefix: true, delay: 1000 }]);
  await page.evaluate(() => {
    dispatchEvent(new StorageEvent("storage", { key: "cahier-logout" }));
    window.stop();
  });
  await expect(page.getByText(checking)).toBeVisible();
  await returnToTab(page);
  await expect(title).toBeVisible();
  await expect(title).toHaveValue("");
});

test("going back to a page kept by the router checks the access again", async ({
  page,
}) => {
  await login(page);
  await page.goto("/historique");
  const history = page.getByRole("heading", { name: "L’historique" });
  await expect(history).toBeVisible();
  const loads = countLoads(page);
  const journal = page.getByRole("link", { name: "Le journal", exact: true });
  await journal.click();
  await expect(page).toHaveURL(/\/journal$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/historique$/);
  await expect(history).toBeVisible();
  await expect.poll(() => loads.count).toBe(1);

  await journal.click();
  await expect(page).toHaveURL(/\/journal$/);
  await page.context().clearCookies();
  await page.evaluate(() => {
    // Kept in sessionStorage, which outlives the reload.
    new MutationObserver(() => {
      if (document.querySelector("h1")?.textContent.includes("historique"))
        sessionStorage.setItem("restored", "1");
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.goBack();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  await expect(history).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("restored"))).toBe(
    null,
  );
  expect(loads.count).toBe(2);
});

test("going back within the corpus checks the access and finds the section", async ({
  page,
  fixtures,
}) => {
  const filler = "Un paragraphe de remplissage.\n\n".repeat(80);
  const file = (mode) =>
    `/api/corpus/file?${new URLSearchParams({ path: "Dossier/Protocole.md", snapshot: "instantane", mode })}`;
  await fixtures([
    {
      path: file("info"),
      json: {
        path: "Dossier/Protocole.md",
        snapshot: "instantane",
        version: 1,
        bytes: 2048,
        mime: "text/markdown",
        history: [],
      },
    },
    {
      path: file("text"),
      json: { body: `# Début\n\n${filler}## Méthode\n\n${filler}` },
    },
  ]);
  await login(page);
  await page.goto("/corpus?path=Dossier%2FProtocole.md&snapshot=instantane");
  const loads = countLoads(page);
  const heading = page.getByRole("heading", { name: "Méthode" });
  await page.locator(".reading-outline > summary").click();
  await page.getByRole("link", { name: "Méthode", exact: true }).click();
  await expect(page).toHaveURL(/fragment=m%C3%A9thode$/);
  await expect(heading).toBeInViewport();
  await page.getByRole("link", { name: "Le journal", exact: true }).click();
  await expect(page).toHaveURL(/\/journal$/);
  expect(loads.count).toBe(0);

  await page.goBack();
  await expect(page).toHaveURL(/fragment=m%C3%A9thode$/);
  await expect(heading).toBeInViewport();
  await expect.poll(() => loads.count).toBe(1);
  // Here the section belongs to the query: this is another page.
  await page.context().clearCookies();
  await page.goBack();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
  await expect(heading).toHaveCount(0);
  expect(loads.count).toBe(2);
});

test("a refresh does not bring the reader back to the section in the address", async ({
  page,
}) => {
  const id = await openSections(page);
  await page.clock.install();
  await page.goto(`/documents/${id}#méthode-détaillée`);
  await expect(
    page.getByRole("heading", { name: "Méthode détaillée" }),
  ).toBeInViewport();
  await page.evaluate(() => scrollTo(0, 0));
  const refreshed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/documents/${id}`,
  );
  await page.clock.runFor(60001);
  await (await refreshed).finished();
  // Leave the refreshed content the time to be displayed.
  await page.clock.runFor(1000);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("the mobile menu moves the focus when the check ends before the navigation", async ({
  page,
  fixtures,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await fixtures([
    { path: "/api/page-data?", prefix: true, delay: 2500 },
    delayedAccess({ delay: 300 }),
  ]);
  // Its accessible name changes while the page loads.
  const link = page.locator('#main-navigation a[href="/documents"]');
  await link.click();
  await returnToTab(page);
  await expect(page.getByText(checking)).toBeVisible();
  await expect(page.getByText(checking)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  // The page being left keeps the focus where it was.
  await expect(link).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Les documents", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#main")).toBeFocused();
  expect(
    await page.evaluate(() => sessionStorage.getItem("cahier-focus-main")),
  ).toBe(null);
});
