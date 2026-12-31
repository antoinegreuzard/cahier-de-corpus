import { test, expect } from "../helpers/browser-fixtures.mjs";

const admin = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
async function login(page) {
  const response = await page.request.post("/api/session", {
    data: { token: process.env.E2E_ADMIN_TOKEN },
  });
  expect(response.ok()).toBe(true);
}
async function publish(page, name, content) {
  for (const [path, data] of [
    [
      "import",
      {
        documents: [{ sourceKey: name, filename: name, title: name, content }],
      },
    ],
    ["publish", {}],
  ])
    expect(
      (
        await page.request.post(`/api/admin/${path}`, { headers: admin, data })
      ).ok(),
    ).toBe(true);
  const documents = await (await page.request.get("/api/documents")).json();
  return documents.find((d) => d.source_key === name).id;
}

test("a refresh asks for the text of a note only when it changed", async ({
  page,
}) => {
  await login(page);
  const name = "texte-stable.md";
  const id = await publish(page, name, "Premier texte.");
  const texts = [],
    details = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname === `/api/documents/${id}`)
      (url.searchParams.has("metadata") ? details : texts).push(url.href);
  });
  await page.clock.install();
  await page.goto(`/documents/${id}`);
  await expect(page.getByText("Premier texte.")).toBeVisible();
  expect(texts).toHaveLength(1);

  const refresh = async () => {
    const { length } = details;
    await page.clock.runFor(60001);
    await expect.poll(() => details.length).toBeGreaterThan(length);
    await page.clock.runFor(1000);
  };
  await refresh();
  await refresh();
  expect(texts).toHaveLength(1);

  await publish(page, name, "Deuxième texte.");
  await refresh();
  await expect(page.getByText("Deuxième texte.")).toBeVisible();
  await expect(page.getByText("Premier texte.")).toHaveCount(0);
  expect(texts).toHaveLength(2);
});

test("a text withdrawn during the reading is no longer shown", async ({
  page,
  fixtures,
}) => {
  await login(page);
  const id = await publish(page, "texte-retiré.md", "Texte bientôt retiré.");
  await page.clock.install();
  await page.goto(`/documents/${id}`);
  await expect(page.getByText("Texte bientôt retiré.")).toBeVisible();
  await fixtures([
    {
      path: `/api/documents/${id}`,
      prefix: true,
      status: 404,
      json: { error: "Document introuvable." },
    },
  ]);
  await page.clock.runFor(60001);
  await expect(page.getByText("Document introuvable.")).toBeVisible();
  await expect(page.getByText("Texte bientôt retiré.")).toHaveCount(0);
});

test("a failed comparison is announced, and its message leaves on the next try", async ({
  page,
}) => {
  await login(page);
  const name = "comparaison.md";
  await publish(page, name, "Ligne ancienne.");
  const id = await publish(page, name, "Ligne nouvelle.");
  await page.goto(`/documents/${id}`);
  const button = page.getByRole("button", { name: "Comparer à la précédente" });
  const previous = (url) =>
    url.pathname === `/api/documents/${id}` &&
    url.searchParams.get("version") === "1";
  await page.route(previous, (route) =>
    route.fulfill({ status: 503, json: { error: "Version indisponible." } }),
  );
  await button.click();
  const alert = page.locator("article [role=alert]");
  await expect(alert).toHaveText("Version indisponible.");
  await page.unroute(previous);
  await button.click();
  await expect(page.locator(".diff .removed")).toHaveText("− Ligne ancienne.");
  await expect(alert).toHaveCount(0);
});

test("saving a note again after a lost answer does not add a second one", async ({
  page,
}) => {
  await login(page);
  await page.goto("/administration");
  const keys = [];
  let lost = false;
  await page.route("**/api/admin/import", async (route) => {
    keys.push(route.request().postDataJSON().documents[0].sourceKey);
    if (lost) return route.continue();
    lost = true;
    // The server has saved the note when the connection drops.
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("connectionreset");
  });
  const title = page.getByLabel("Titre", { exact: true });
  const content = page.getByLabel("Contenu · Markdown accepté");
  const save = page.getByRole("button", { name: "Enregistrer la note" });
  const saved = page.locator(".notice[role=status]");
  await title.fill("Note sans réponse");
  await content.fill("Une seule fois.");
  await save.click();
  await expect(page.locator(".notice[role=alert]")).toBeVisible();
  await expect(content).toHaveValue("Une seule fois.");
  await save.click();
  await expect(saved).toContainText("enregistrée");
  await expect(title).toHaveValue("");
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const status = await (await page.request.get("/api/admin/status")).json();
  expect(
    status.documents.filter((d) => d.title === "Note sans réponse"),
  ).toHaveLength(1);

  // Another note typed over the one whose answer was lost.
  lost = false;
  await title.fill("Première note");
  await content.fill("Premier texte.");
  await save.click();
  await expect(page.locator(".notice[role=alert]")).toBeVisible();
  await title.fill("Une autre note");
  await content.fill("Un autre texte.");
  await save.click();
  await expect(title).toHaveValue("");
  expect(new Set(keys).size).toBe(3);
  const after = await (await page.request.get("/api/admin/status")).json();
  expect(
    after.documents
      .map((d) => d.title)
      .filter((name) => ["Première note", "Une autre note"].includes(name)),
  ).toHaveLength(2);
});

const corpusFile = (path, snapshot, info, body) => [
  {
    path: `/api/corpus/file?${new URLSearchParams({ path, snapshot, mode: "info" })}`,
    json: { path, snapshot, bytes: 2048, mime: "text/markdown", ...info },
  },
  {
    path: `/api/corpus/file?${new URLSearchParams({ path, snapshot, mode: "text" })}`,
    json: { body },
  },
];

test("the history of a corpus file shows the version being read", async ({
  page,
  fixtures,
}) => {
  const path = "Dossier/Protocole.md";
  // The publication being read did not change the file: it is not listed.
  await fixtures(
    corpusFile(
      path,
      "intermediaire",
      {
        version: 1,
        history: [
          { snapshot: "recente", path, version: 2 },
          { snapshot: "ancienne", path, version: 1 },
        ],
      },
      "# Protocole",
    ),
  );
  await login(page);
  await page.goto(
    `/corpus?${new URLSearchParams({ path, snapshot: "intermediaire" })}`,
  );
  const history = page
    .locator("label", { hasText: "Historique" })
    .locator("select");
  await expect(history.locator("option:checked")).toHaveText("Version 1");
  await history.selectOption({ label: "Version 2" });
  await expect(page).toHaveURL(/snapshot=recente/);
});

test("opening the same section of a corpus file again scrolls back to it", async ({
  page,
  fixtures,
}) => {
  // Stored with decomposed accents, unlike the links of its text.
  const path = "Dossier/Étapes.md".normalize("NFD"),
    snapshot = "instantane";
  const filler = "Un paragraphe de remplissage.\n\n".repeat(80);
  const body = `# Début\n\n[Vers la méthode](#méthode)\n\n[Par le nom](Étapes.md#méthode)\n\n${filler}## Méthode\n\n[Haut de page](#top)\n\n${filler}`;
  await fixtures(
    // The server finds the file under both forms and gives the stored one.
    [path, path.normalize("NFC")].flatMap((asked) =>
      corpusFile(asked, snapshot, { path, version: 1, history: [] }, body),
    ),
  );
  await login(page);
  await page.goto(`/corpus?${new URLSearchParams({ path, snapshot })}`);
  const heading = page.getByRole("heading", { name: "Méthode" });
  await page.locator(".reading-outline > summary").click();
  for (const name of ["Méthode", "Vers la méthode", "Par le nom"]) {
    const link = page.getByRole("link", { name, exact: true });
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => scrollTo(0, 0));
      await expect(heading).not.toBeInViewport();
      // A keyboard activation does not depend on the scroll position.
      await link.focus();
      await link.press("Enter");
      await expect(page).toHaveURL(/fragment=m%C3%A9thode/);
      await expect(heading).toBeInViewport();
      // The router may still scroll once the page has settled.
      await page.waitForTimeout(500);
      await expect(heading).toBeInViewport();
    }
  }
  await page.getByRole("link", { name: "Haut de page" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test("the next page of a list being replaced is not opened", async ({
  page,
}) => {
  await login(page);
  const documents = Array.from({ length: 30 }, (_, i) => ({
    sourceKey: `pages/note-${i}.md`,
    filename: `note-${i}.md`,
    title: `Note paginée ${i}`,
    content: `Texte ${i}`,
  }));
  documents.push({
    sourceKey: "pages/seul.csv",
    filename: "seul.csv",
    title: "Tableau seul",
    content: "a,b\n1,2",
  });
  for (const [path, data] of [
    ["import", { documents }],
    ["publish", {}],
  ])
    expect(
      (
        await page.request.post(`/api/admin/${path}`, { headers: admin, data })
      ).ok(),
    ).toBe(true);
  await page.goto("/documents");
  const next = page.getByRole("button", { name: /Suivant/ });
  await expect(next).toBeEnabled();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/documents" && url.search !== "",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  const requested = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has("format"),
  );
  await page
    .locator(".search-filters label", { hasText: /^Format/ })
    .locator("select")
    .selectOption("csv");
  await requested;
  await next.click();
  release();
  await expect(page).toHaveURL(/format=csv$/);
  await expect(
    page.getByRole("heading", { name: "Tableau seul" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Réinitialiser" }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await next.click();
  await expect(page).toHaveURL(/offset=24$/);

  // A search given up for another page leaves no trace in the controls.
  let answer;
  const slow = new Promise((resolve) => {
    answer = resolve;
  });
  await page.route(
    (url) => url.searchParams.get("q") === "abandon",
    async (route) => {
      await slow;
      await route.abort();
    },
  );
  const search = page.getByRole("textbox", {
    name: "Rechercher dans les documents",
  });
  const searched = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("q") === "abandon",
  );
  await search.fill("abandon");
  await searched;
  await page
    .getByRole("navigation", { name: "Navigation principale" })
    .getByRole("link", { name: "Les documents", exact: true })
    .click();
  await expect(page).toHaveURL(/\/documents$/);
  await expect(search).toHaveValue("");
  await next.click();
  await expect(page).toHaveURL(/\/documents\?offset=24$/);
  answer();
});

test("a filter chosen while the page is loading does not lose the previous one", async ({
  page,
}) => {
  await login(page);
  await page.goto("/documents");
  const search = page.getByRole("textbox", {
    name: "Rechercher dans les documents",
  });
  await expect(search).toBeVisible();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/documents" && url.search !== "",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  const requested = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has("sort"),
  );
  await page.getByLabel("Trier par").selectOption("recent");
  await requested;
  const searched = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("q") === "protocole",
  );
  await search.fill("protocole");
  await searched;
  release();
  await expect(page).toHaveURL(/q=protocole/);
  expect(new URL(page.url()).searchParams.get("sort")).toBe("recent");

  await page.getByRole("button", { name: "Réinitialiser" }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await expect(search).toHaveValue("");
});

test("without a corpus, the index panel does not load forever", async ({
  page,
  fixtures,
}) => {
  await fixtures([{ path: "/api/search-index", json: null }]);
  await login(page);
  await page.goto("/administration");
  await expect(
    page.getByText("Aucun corpus n’est configuré sur cette installation."),
  ).toBeVisible();
  await expect(page.getByText("Chargement de l’index…")).toHaveCount(0);
});

test("the import buttons show the keyboard focus", async ({ page }) => {
  await login(page);
  await page.goto("/administration");
  const inputs = page.locator(".upload-actions input");
  await expect(inputs.first()).toBeEnabled();
  for (let i = 0; i < (await inputs.count()); i++) {
    const label = page.locator(".upload-actions label").nth(i);
    const outline = () =>
      label.evaluate((node) => getComputedStyle(node).outlineStyle);
    expect(await outline()).toBe("none");
    await inputs.nth(i).focus();
    // Focus set by a script is only visible after a keyboard action.
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(inputs.nth(i)).toBeFocused();
    expect(await outline()).toBe("solid");
  }
});
