import { expect, test } from "@playwright/test";
import { performance } from "node:perf_hooks";

const clients = 8;
const rounds = 8;
const localRequest = { timeout: 3_000, maxRedirects: 0 };
const p95BudgetMs = 1_000;
const marker = "Sirius";

test("authenticated reading stays responsive under concurrent requests", async ({
  baseURL,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  expect(
    baseURL,
    "La charge cible uniquement le serveur de test local",
  ).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/?$/);

  const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
  const documents = Array.from({ length: 64 }, (_, index) => {
    const filename = `charge-${index + 1}.md`;
    const title = `Charge locale ${index === 0 ? marker : index + 1}`;
    return {
      sourceKey: `Charge/${filename}`,
      filename,
      title,
      content: `# ${title}\n\n${"Texte fictif pour les mesures du carnet.\n\n".repeat(64)}`,
    };
  });
  expect(
    (
      await request.post("/api/admin/import", {
        ...localRequest,
        headers,
        data: { documents },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post("/api/admin/publish", {
        ...localRequest,
        headers,
        data: {},
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post("/api/session", {
        ...localRequest,
        data: { token: process.env.E2E_VIEWER_TOKEN },
      })
    ).status(),
  ).toBe(200);

  const searchPath = `/api/documents?q=${marker}`;
  const search = await request.get(searchPath, localRequest);
  expect(search.status()).toBe(200);
  const matches = await search.json();
  expect(matches).toEqual([
    expect.objectContaining({ title: documents[0].title }),
  ]);
  const { id } = matches[0];

  const routes = [
    {
      name: "Liste SSR",
      path: "/documents",
      format: "text",
      valid: (html) => html.includes("Charge locale"),
    },
    {
      name: "Recherche API",
      path: searchPath,
      format: "json",
      valid: (results) =>
        Array.isArray(results) && results.length === 1 && results[0]?.id === id,
    },
    {
      name: "Lecture API",
      path: `/api/documents/${encodeURIComponent(id)}`,
      format: "json",
      valid: (document) => document?.body === documents[0].content,
    },
  ];

  async function measure(route) {
    const start = performance.now();
    let response;
    try {
      response = await request.get(route.path, localRequest);
      const status = response.status();
      if (status !== 200)
        return { ms: performance.now() - start, error: `HTTP ${status}` };
      const body = await response[route.format]();
      return {
        ms: performance.now() - start,
        error: route.valid(body) ? null : "Contenu inattendu",
      };
    } catch (error) {
      return { ms: performance.now() - start, error: String(error) };
    } finally {
      await response?.dispose();
    }
  }

  for (const route of routes) {
    const warmup = await measure(route);
    expect(warmup.error, `${route.name} pendant la chauffe`).toBeNull();
  }

  const results = routes.map(() => []);
  await Promise.all(
    Array.from({ length: clients }, async (_, client) => {
      for (let round = 0; round < rounds; round++) {
        for (let step = 0; step < routes.length; step++) {
          const index = (client + round + step) % routes.length;
          results[index].push(await measure(routes[index]));
        }
      }
    }),
  );

  const report = routes.map(({ name }, index) => {
    const samples = results[index].sort((a, b) => a.ms - b.ms);
    const errors = samples.filter((sample) => sample.error !== null);
    return {
      route: name,
      requests: samples.length,
      errors: errors.length,
      firstError: errors[0]?.error,
      p95Ms: samples[Math.ceil(samples.length * 0.95) - 1].ms,
    };
  });
  console.table(report);
  await testInfo.attach("charge.json", {
    contentType: "application/json",
    body: JSON.stringify({ clients, rounds, p95BudgetMs, routes: report }),
  });
  for (const result of report) {
    expect.soft(result.requests, result.route).toBe(clients * rounds);
    expect
      .soft(result.errors, `${result.route} ${result.firstError ?? ""}`)
      .toBe(0);
    expect.soft(result.p95Ms, result.route).toBeLessThanOrEqual(p95BudgetMs);
  }
});
