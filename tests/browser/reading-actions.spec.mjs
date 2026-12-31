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
