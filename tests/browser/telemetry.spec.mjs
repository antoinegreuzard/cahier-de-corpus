import { test, expect } from "../helpers/browser-fixtures.mjs";
const origin = "https://cahier-de-corpus.example.test";
test("Next SDK hooks sanitize outgoing URLs under the nonce CSP; local visits never load collectors", async ({
  page,
}) => {
  const loaded = [];
  page.on("request", (r) => {
    if (r.url().includes("/_vercel/")) loaded.push(r.url());
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Entrer dans les archives" }),
  ).toBeVisible();
  expect(loaded).toEqual([]);
  const emitted = [];
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      window.violations.push(e.violatedDirective),
    );
  });
  await page.route(origin + "/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (
      url.pathname.endsWith("/script.js") &&
      url.pathname.startsWith("/_vercel/")
    ) {
      const key = url.pathname.includes("speed-insights") ? "si" : "va";
      // Synthetic intake only: exercise the real installed SDK's beforeSend registration
      // and dynamic script loading, without sending fixture events to Vercel production.
      return route.fulfill({
        contentType: "application/javascript",
        body: `(() => {
        const queue = window.${key}q || [];
        const handler = queue.find(item => item[0] === 'beforeSend')?.[1];
        const event = handler?.({type:'${key === "si" ? "vital" : "pageview"}',url:location.href,${key === "si" ? "route:'/corpus?path=secret'," : ""}});
        if(event) fetch('/_vercel/test-intake',{method:'POST',body:JSON.stringify(event)});
        window.${key} = function() {};
      })();`,
      });
    }
    if (url.pathname === "/_vercel/test-intake") {
      emitted.push({
        body: JSON.parse(req.postData()),
        headers: await req.allHeaders(),
      });
      return route.fulfill({ status: 204 });
    }
    const response = await page.request.fetch(
      "http://127.0.0.1:3100" + url.pathname + url.search,
      {
        method: req.method(),
        headers: await req.allHeaders(),
        maxRedirects: 0,
      },
    );
    return route.fulfill({ response });
  });
  await page.goto(
    origin + "/corpus?path=private%2Fsecret.md&snapshot=secret#secret",
  );
  await expect.poll(() => emitted.length).toBe(2);
  for (const event of emitted) {
    expect(event.body.url).toBe(origin + "/corpus");
    expect(JSON.stringify(event.body)).not.toContain("secret");
    expect(event.headers.referer).toBeUndefined();
  }
  expect(await page.evaluate(() => window.violations)).toEqual([]);
  emitted.length = 0;
  await page.goto(origin + "/administration");
  await expect(page.locator('script[src*="/_vercel/"]')).toHaveCount(2);
  expect(emitted).toEqual([]);
});
