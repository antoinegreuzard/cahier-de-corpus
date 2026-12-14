import { test, expect } from "../helpers/browser-fixtures.mjs";

for (const route of ["/journal", "/historique"]) {
  test(`${route}: new publications appear at the periodic refresh without navigation`, async ({
    page,
  }) => {
    const headers = { authorization: `Bearer ${process.env.E2E_ADMIN_TOKEN}` };
    const publish = async (suffix) => {
      const result = await page.request.post("/api/admin/import", {
        headers,
        data: {
          documents: [
            {
              sourceKey: `refresh-${route.slice(1)}-${suffix}.md`,
              filename: "refresh.md",
              title: `Nouvelle publication ${suffix}`,
              content: `# Publication ${suffix}`,
            },
          ],
        },
      });
      expect(result.ok()).toBe(true);
      expect(
        (
          await page.request.post("/api/admin/publish", { headers, data: {} })
        ).ok(),
      ).toBe(true);
    };
    await publish("avant");
    await page.request.post("/api/session", {
      data: { token: process.env.E2E_VIEWER_TOKEN },
    });
    await page.clock.install();
    await page.goto(route);
    await expect(page.locator(".timeline-item").first()).toBeVisible();
    const before = await page.locator(".timeline-item").count();
    await publish("apres");
    await page.clock.runFor(60001);
    await expect(page.locator(".timeline-item")).toHaveCount(before + 1);
    await expect(page.locator(".timeline-item").first()).toContainText(
      "Nouvelle publication apres",
    );
  });
}
