import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const webVitalsBundle = readFileSync(
  new URL("./web-vitals.iife.js", import.meta.resolve("web-vitals")),
  "utf8",
);
const sampleCount = 5;
const budgets = { LCP: 2500, CLS: 0.1, INP: 200 };
const title = "Azimut, cahier de terrain";
const sourceKey = "web-vitals/azimut.md";

function observeVitals({ onLCP, onCLS, onINP }) {
  const metrics = (globalThis.__cahierWebVitals = {});
  const record = ({ name, value }) => {
    metrics[name] = value;
  };
  onLCP(record, { reportAllChanges: true });
  onCLS(record, { reportAllChanges: true });
  onINP(record, { reportAllChanges: true, durationThreshold: 16 });
}

async function prepare(request) {
  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  const imported = await request.post("/api/admin/import", {
    headers,
    data: {
      documents: [
        {
          sourceKey,
          filename: "azimut.md",
          title,
          content: Array.from(
            { length: 40 },
            (_, i) =>
              `## Observation ${i + 1}\n\nUne mesure est reportée dans le carnet de terrain.`,
          ).join("\n\n"),
        },
        ...Array.from({ length: 16 }, (_, i) => ({
          sourceKey: `web-vitals/cahier-${i + 1}.md`,
          filename: `cahier-${i + 1}.md`,
          title: `Cahier de mesures ${i + 1}`,
          content: "Une page fictive pour la recherche documentaire.",
        })),
      ],
    },
  });
  expect(imported.ok(), "Import the performance fixture").toBe(true);
  const published = await request.post("/api/admin/publish", {
    headers,
    data: {},
  });
  expect(published.ok(), "Publish the performance fixture").toBe(true);
  const session = await request.post("/api/session", {
    data: { token: process.env.E2E_VIEWER_TOKEN },
  });
  expect(session.ok(), "Open the reader session").toBe(true);

  const documents = await request.get("/api/documents?q=azimut");
  expect(documents.ok(), "Find the published fixture").toBe(true);
  const document = (await documents.json()).find(
    (item) => item.source_key === sourceKey,
  );
  expect(document?.id, "Published Markdown document ID").toBeTruthy();
  return {
    storageState: await request.storageState(),
    readerPath: `/documents/${encodeURIComponent(document.id)}`,
  };
}

async function searchDocuments(page) {
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Cahier de mesures 1", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Rechercher dans les documents" })
    .pressSequentially("azimut");
  await expect(page).toHaveURL(/q=azimut/);
  await expect(page.locator(".document-card")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

async function filterOutline(page) {
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByText("Sommaire", { exact: true }).tap();
  const outline = page.getByRole("navigation", {
    name: "Sommaire du document",
  });
  await expect(outline.getByRole("link")).toHaveCount(40);
  await page
    .getByRole("textbox", { name: "Filtrer le sommaire" })
    .pressSequentially("40");
  await expect(outline.getByRole("link")).toHaveCount(1);
  await expect(
    outline.getByRole("link", { name: "Observation 40" }),
  ).toBeVisible();
}

async function measure(browser, { baseURL, storageState }, path, interact) {
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await context.addInitScript({
      content: `${webVitalsBundle}\n(${observeVitals.toString()})(webVitals);`,
    });
    const page = await context.newPage();
    const response = await page.goto(path);
    expect(response?.ok(), `Load ${path}`).toBe(true);
    await interact(page);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              requestIdleCallback(resolve, { timeout: 1_000 }),
            ),
          ),
        ),
    );
    await expect
      .poll(() => page.evaluate(() => globalThis.__cahierWebVitals), {
        message: `Chromium must report LCP, CLS and INP on ${path}`,
      })
      .toEqual({
        LCP: expect.any(Number),
        CLS: expect.any(Number),
        INP: expect.any(Number),
      });
    return await page.evaluate(() => globalThis.__cahierWebVitals);
  } finally {
    await context.close();
  }
}

test("authenticated search and reading stay within Core Web Vitals budgets", async ({
  browser,
  baseURL,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  const { storageState, readerPath } = await prepare(request);
  const report = [];
  for (const { name, path, interact } of [
    {
      name: "Documents search",
      path: "/documents?folder=web-vitals%2F",
      interact: searchDocuments,
    },
    { name: "Markdown reader", path: readerPath, interact: filterOutline },
  ]) {
    const samples = await test.step(name, async () => {
      const measurements = [];
      for (let run = 0; run < sampleCount; run++)
        measurements.push(
          await measure(browser, { baseURL, storageState }, path, interact),
        );
      return measurements;
    });
    for (const [metric, limit] of Object.entries(budgets)) {
      const values = samples.map((sample) => sample[metric]);
      const sorted = values.toSorted((a, b) => a - b);
      const p75 = sorted[Math.ceil(sorted.length * 0.75) - 1];
      report.push({ route: name, metric, p75, limit, values });
    }
  }
  await testInfo.attach("core-web-vitals", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
  console.table(report);
  for (const { route, metric, p75, limit, values } of report)
    expect(
      p75,
      `${route} ${metric} p75 (samples: ${values.join(", ")})`,
    ).toBeLessThanOrEqual(limit);
});
