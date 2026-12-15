import { test, expect } from "../helpers/browser-fixtures.mjs";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { fixture, origin } from "../helpers/account-login.mjs";
import { ReaderAccess } from "../../server/reader-access.ts";

for (const javaScriptEnabled of [true, false]) {
  test.describe(
    javaScriptEnabled ? "JavaScript enabled" : "JavaScript disabled",
    () => {
      test.use({ javaScriptEnabled });
      for (const [provider, role] of [
        ["google", "admin"],
        ["github", "admin"],
        ["google", "reader"],
      ]) {
        test(`${provider} ${role}: cross-site account choice opens the authenticated page without a reload`, async ({
          page,
        }) => {
          const cleanup = [];
          const f = await fixture({ after: (fn) => cleanup.push(fn) });
          if (role === "reader") {
            new ReaderAccess(f.store.db).create({
              kind: "google",
              email: "reader@example.com",
            });
            f.remote.email = "reader@example.com";
          }
          const homes = [];
          const providerOrigin =
            provider === "google"
              ? "https://accounts.google.com"
              : "https://github.com";
          const started = await f.start(provider);
          await page.context().addCookies([
            {
              name: "cahier_oauth",
              value: started.cookie.split("=")[1],
              domain: new URL(origin).hostname,
              path: "/api/auth",
              secure: true,
              httpOnly: true,
              sameSite: "Lax",
            },
          ]);
          try {
            // Intercept every request: real callback/session code, synthetic provider
            // and SSR shell. No real account, provider or production site is contacted.
            await page.route("**/*", async (route) => {
              const request = route.request();
              const url = new URL(request.url());
              if (url.origin === providerOrigin) {
                const query = new URLSearchParams({
                  state: url.searchParams.get("state"),
                  code: "test-code",
                });
                return route.fulfill({
                  contentType: "text/html; charset=utf-8",
                  body: `<a href="${origin}/api/auth/${provider}/callback?${query}">Choisir le compte de test</a>`,
                });
              }
              if (url.origin !== origin) return route.abort();
              const requestHeaders = await request.allHeaders();
              const cookie = requestHeaders.cookie;
              if (url.pathname === "/") {
                const access = await (
                  await f.get("/api/access", cookie)
                ).json();
                homes.push({ allowed: access.allowed, role: access.role });
                expect(requestHeaders.referer).toBeUndefined();
                return route.fulfill({
                  contentType: "text/html; charset=utf-8",
                  headers: { "cache-control": "private, no-store" },
                  body: access.allowed
                    ? "<h1>Archives privées</h1>"
                    : `<h1>Connexion</h1><a href="${providerOrigin}/test-choice?state=${started.state}">Continuer</a>`,
                });
              }
              if (url.pathname === "/connection.css")
                return route.fulfill({
                  contentType: "text/css",
                  body: await readFile("public/connection.css", "utf8"),
                });
              const response = await f.get(url.pathname + url.search, cookie);
              const headers = Object.fromEntries(response.headers);
              const cookies = response.headers.getSetCookie();
              if (cookies.length) headers["set-cookie"] = cookies.join("\n");
              return route.fulfill({
                status: response.status,
                headers,
                body: Buffer.from(await response.arrayBuffer()),
              });
            });
            await page.goto(origin);
            await page
              .getByRole("link", { name: "Continuer", exact: true })
              .click();
            await expect(page).toHaveURL(
              (url) => url.origin === providerOrigin,
            );
            await page
              .getByRole("link", { name: "Choisir le compte de test" })
              .click();
            await expect(
              page.getByRole("heading", { name: "Archives privées" }),
            ).toBeVisible();
            await expect(page).toHaveURL(origin + "/");
            expect(homes).toEqual([
              { allowed: false, role: null },
              { allowed: true, role },
            ]);
            const session = (await page.context().cookies(origin)).find(
              (cookie) => cookie.name === "cahier_session",
            );
            expect(session).toMatchObject({
              httpOnly: true,
              secure: true,
              sameSite: "Strict",
            });
          } finally {
            for (const fn of cleanup) await fn();
          }
        });
      }
    },
  );
}

test("OAuth transition remains compact, accessible and usable when automatic navigation is blocked", async ({
  page,
}) => {
  const cleanup = [];
  const f = await fixture({ after: (fn) => cleanup.push(fn) });
  try {
    const response = await f.callback(await f.start("google"));
    const html = (await response.text()).replace(
      /<meta http-equiv="refresh"[^>]*>/,
      "",
    );
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/connection.css")
        return route.fulfill({
          contentType: "text/css",
          body: await readFile("public/connection.css", "utf8"),
        });
      return route.fulfill({
        contentType: "text/html",
        headers: {
          "content-security-policy": response.headers.get(
            "content-security-policy",
          ),
          "referrer-policy": "no-referrer",
        },
        body: html,
      });
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [320, 375, 768, 1280, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(origin + "/return-fixture");
      await expect(
        page.getByRole("heading", { name: "Ouverture du carnet…" }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await expect(page.locator(".connection-progress span")).toHaveCSS(
        "animation-name",
        "none",
      );
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("link", { name: "Accéder au carnet" }),
      ).toBeFocused();
    }
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.getByRole("link", { name: "Accéder au carnet" }).click();
    await expect(page).toHaveURL(origin + "/");
  } finally {
    for (const fn of cleanup) await fn();
  }
});
