import { test, expect } from "../helpers/browser-fixtures.mjs";

const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
const failures = {
  "coupure réseau": (route) => route.abort(),
  "page HTML d’un proxy": (route) =>
    route.fulfill({
      status: 502,
      contentType: "text/html",
      body: "<html>Bad gateway</html>",
    }),
};

async function publishNote(request, name) {
  for (const [path, data] of [
    [
      "/api/admin/import",
      {
        documents: [
          {
            sourceKey: `${name}.md`,
            filename: `${name}.md`,
            title: name,
            content: `# ${name}`,
          },
        ],
      },
    ],
    ["/api/admin/publish", {}],
  ])
    expect((await request.post(path, { headers, data })).ok()).toBe(true);
}
const login = (page) =>
  page.request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });

for (const [name, fail] of Object.entries(failures))
  test(`${name} : les documents restent affichés, puis l’actualisation reprend`, async ({
    page,
  }) => {
    await publishNote(page.request, "panne-passagere");
    await login(page);
    await page.clock.install();
    await page.goto("/documents?q=panne-passagere");
    const card = page.locator(".document-card");
    await expect(card).toHaveCount(1);
    await page.route("**/api/document-catalog?**", fail);
    await page.clock.runFor(60001);
    const warning = page.getByText("Actualisation impossible.");
    await expect(warning).toBeVisible();
    await expect(card).toHaveCount(1);
    await page.unroute("**/api/document-catalog?**");
    await page.getByRole("button", { name: "Réessayer" }).click();
    await expect(warning).toHaveCount(0);
    await expect(card).toHaveCount(1);
  });

test("un refus ou une absence remplace toujours le contenu affiché", async ({
  page,
}) => {
  await publishNote(page.request, "retrait");
  await login(page);
  await page.clock.install();
  await page.goto("/documents?q=retrait");
  await expect(page.locator(".document-card")).toHaveCount(1);
  await page.route("**/api/document-catalog?**", (route) =>
    route.fulfill({ status: 404, json: { error: "Contenu retiré." } }),
  );
  await page.clock.runFor(60001);
  await expect(page.getByText("Contenu retiré.")).toBeVisible();
  await expect(page.locator(".document-card")).toHaveCount(0);
  await expect(page.getByText("Actualisation impossible.")).toHaveCount(0);

  await page.route("**/api/document-catalog?**", (route) =>
    route.fulfill({ status: 401, contentType: "text/html", body: "refus" }),
  );
  await page.clock.runFor(60001);
  await page.waitForURL((url) => url.pathname === "/");
});

test("une déconnexion en panne est signalée et peut être relancée", async ({
  page,
}) => {
  await login(page);
  await page.goto("/");
  await page.route("**/api/session", (route) => route.abort());
  const leave = page.getByRole("button", { name: "Fermer la session" });
  await leave.click();
  await expect(
    page.getByText("La déconnexion n’a pas pu être confirmée."),
  ).toBeVisible();
  await expect(leave).toBeEnabled();
  await page.unroute("**/api/session");
  await leave.click();
  await expect(page.getByLabel("Clé d’accès")).toBeVisible();
});
