import { test, expect } from "../helpers/browser-fixtures.mjs";
import { openStore } from "../../server/store.ts";
import { tick } from "../../server/schedule.ts";
import { publicationCatalog } from "../../server/publication-catalog.ts";

const login = async (request) => {
  const response = await request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  expect(response.ok()).toBe(true);
};

test("history opens a selected publication, returns to the list and paginates publications and changes", async ({
  page,
  fixtures,
}) => {
  await login(page.request);
  const publications = Array.from({ length: 21 }, (_, i) => ({
    id: `proof-${i}`,
    date: "2026-10-30",
    created_at: "2026-10-30T19:00:00.000Z",
    source: "carnet",
    mode: "manual",
    files: 51,
    added: 51,
    updated: 0,
    removed: 0,
    preview: [],
    href: null,
  }));
  const changes = Array.from({ length: 51 }, (_, i) => ({
    id: `change-${i}`,
    title: `Pièce synthétique ${i}`,
    path: `fixture-${i}.md`,
    kind: "added",
    version: 1,
    previousVersion: null,
    href: null,
  }));
  await fixtures([
    {
      path: "/api/publication-catalog?offset=0&publication=proof-0",
      json: { items: [publications[0]], total: 1 },
    },
    {
      path: "/api/publication-catalog?offset=0&publication=",
      json: { items: publications.slice(0, 20), total: 21 },
    },
    {
      path: "/api/publication-catalog?offset=20&publication=",
      json: { items: publications.slice(20), total: 21 },
    },
    ...publications.flatMap((p) => [
      {
        path: `/api/publication-catalog/${p.id}?offset=0`,
        json: { items: changes.slice(0, 50), total: 51 },
      },
      {
        path: `/api/publication-catalog/${p.id}?offset=50`,
        json: { items: changes.slice(50), total: 51 },
      },
    ]),
  ]);
  await page.goto("/historique?publication=proof-0");
  await expect(page.locator(".timeline-item")).toHaveCount(1);
  await expect(page.locator(".change")).toHaveCount(50);
  const changePages = page.getByRole("navigation", {
    name: "Pages des changements",
  });
  await expect(
    changePages.getByRole("button", { name: "Précédent" }),
  ).toBeDisabled();
  await changePages.getByRole("button", { name: "Suivant" }).click();
  await expect(page.locator(".change")).toHaveCount(1);
  await expect(page.locator(".change")).toContainText("Pièce synthétique 50");
  await expect(
    changePages.getByRole("button", { name: "Suivant" }),
  ).toBeDisabled();
  await changePages.getByRole("button", { name: "Précédent" }).click();
  await expect(page.locator(".change")).toHaveCount(50);
  await page.getByRole("link", { name: "Tout l’historique" }).click();
  await expect(page).toHaveURL(/\/historique$/);
  await expect(page.locator(".timeline-item")).toHaveCount(20);
  const pages = page.getByRole("navigation", {
    name: "Pages des publications",
    exact: true,
  });
  await pages.getByRole("button", { name: "Suivant" }).click();
  await expect(page.locator(".timeline-item")).toHaveCount(1);
  await expect(pages).toContainText("21–21 / 21");
  await expect(pages.getByRole("button", { name: "Suivant" })).toBeDisabled();
  await pages.getByRole("button", { name: "Précédent" }).click();
  await expect(page.locator(".timeline-item")).toHaveCount(20);
});

test("journal and history explain the absence of publications", async ({
  page,
  fixtures,
}) => {
  await login(page.request);
  await fixtures([
    {
      path: "/api/publication-catalog?",
      prefix: true,
      json: { items: [], total: 0 },
    },
  ]);
  for (const route of ["/journal", "/historique"]) {
    await page.goto(route);
    await expect(
      page.getByText(/Aucune publication pour le moment/),
    ).toBeVisible();
    await expect(page.locator(".timeline-item")).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Pages des publications" }),
    ).toHaveCount(0);
  }
});

test("journal and history display the actual Paris date of a delayed daily release", async ({
  page,
  fixtures,
}) => {
  const store = openStore();
  let feed;
  try {
    tick(store, new Date("2026-10-24T12:00:00Z"));
    store.import([{ sourceKey: "late-ui.md", content: "# Rattrapage fictif" }]);
    tick(store, new Date("2026-10-26T23:30:00Z"));
    feed = publicationCatalog(store).list();
  } finally {
    store.close();
  }
  await login(page.request);
  await fixtures([
    { path: "/api/publication-catalog?", prefix: true, json: feed },
    {
      path: `/api/publication-catalog/${feed.items[0].id}?`,
      prefix: true,
      json: { items: [], total: 0 },
    },
  ]);
  for (const route of ["/journal", "/historique"]) {
    await page.goto(route);
    await expect(page.locator(".timeline-date > span")).toHaveText(
      /27 octobre 2026/,
    );
    await expect(page.locator(".timeline-date small")).toHaveText(
      /Bilan quotidien.*00:30.*Paris/,
    );
  }
});

test("unknown routes expose no private document in anonymous or reader HTML and RSC", async ({
  page,
}) => {
  const marker = "PRIVATE_NOT_FOUND_FIXTURE_62130";
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  expect(
    (
      await page.request.post("/api/admin/import", {
        headers,
        data: {
          documents: [
            {
              sourceKey: "not-found-fixture.md",
              filename: "not-found-fixture.md",
              title: marker,
              content: `# ${marker}`,
            },
          ],
        },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (await page.request.post("/api/admin/publish", { headers, data: {} })).ok(),
  ).toBe(true);
  for (const authenticated of [false, true]) {
    if (authenticated) await login(page.request);
    for (const rsc of [false, true]) {
      const response = await page.request.get("/route-inconnue", {
        headers: rsc ? { RSC: "1" } : {},
      });
      expect(response.status()).toBe(404);
      expect(await response.text()).not.toContain(marker);
    }
    await page.goto("/route-inconnue");
    await expect(
      page.getByRole("heading", { name: "Cette page n’existe pas." }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Revenir à l’accueil" }),
    ).toHaveAttribute("href", "/");
    expect(await page.content()).not.toContain(marker);
  }
});
