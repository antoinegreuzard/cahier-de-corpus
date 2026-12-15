import { test as base, expect } from "@playwright/test";
export const test = base.extend({
  page: async ({ page, javaScriptEnabled }, use) => {
    if (process.env.CAHIER_COVERAGE !== "true" || javaScriptEnabled === false)
      return use(page);
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    try {
      await use(page);
    } finally {
      const { collectBrowser } =
        await import("../../scripts/test-coverage/browser.mjs");
      await collectBrowser(page);
    }
  },
  fixtures: async ({ request }, use) => {
    const set = async (rules) => {
      const r = await request.post("http://127.0.0.1:3101/__fixtures", {
        data: rules,
      });
      expect(r.ok()).toBe(true);
    };
    await set([]);
    await use(set);
    await set([]);
  },
  // Always reset the shared test backend, including tests without overrides.
  _reset: [
    async ({ fixtures }, use) => {
      void fixtures;
      await use();
    },
    { auto: true },
  ],
});
export { expect };
