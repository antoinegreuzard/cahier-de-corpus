import test from "node:test";
import assert from "node:assert/strict";
import { verifyDeployment } from "../../scripts/smoke-check.ts";

const responses = {
  "/": {
    status: 200,
    headers: {
      "cache-control": "private, no-store",
      "content-security-policy": "script-src 'self' 'nonce-fixture'",
    },
    body: '<title>Cahier de corpus</title><h1>Entrer dans les archives</h1><script nonce="fixture" src="/_next/static/app.js"></script><link href="/_next/static/app.css">',
  },
  "/_next/static/app.js": { status: 200, body: "/* application */" },
  "/_next/static/app.css": { status: 200, body: "body { margin: 0; }" },
  "/_vercel/insights/script.js": { status: 200, body: "/* analytics */" },
  "/_vercel/speed-insights/script.js": { status: 200, body: "/* speed */" },
  "/api/health": { status: 200, body: '{"ok":true}' },
  "/api/access": { status: 200, body: '{"allowed":false}' },
  "/api/documents": { status: 401, body: "{}" },
  "/api/export": { status: 401, body: "{}" },
  "/feed.xml": { status: 410, body: "" },
};
const get =
  (overrides = {}) =>
  async (path) =>
    ({ ...responses, ...overrides })[path];

test("deployment checks cover the page, bundles, backend and private archives", async () => {
  const paths = [];
  await verifyDeployment("https://example.vercel.app", async (path) => {
    paths.push(path);
    return responses[path];
  });
  assert.deepEqual(paths.sort(), Object.keys(responses).sort());
});
test("the smoke test reads the configured site name from the HTML title", async () => {
  const homepage = {
    ...responses["/"],
    body: responses["/"].body.replace(
      "Cahier de corpus",
      "L&#x27;archive &amp; ses sources",
    ),
  };
  const fixture = get({ "/": homepage });
  await assert.rejects(
    verifyDeployment("https://example.vercel.app", fixture),
    /Le titre doit correspondre au nom configuré/,
  );
  await verifyDeployment(
    "https://example.vercel.app",
    fixture,
    false,
    "L'archive & ses sources",
  );
});
test("a static page cannot hide a broken backend", async () => {
  await assert.rejects(
    verifyDeployment(
      "https://example.vercel.app",
      get({
        "/api/health": { status: 503, body: "{}" },
      }),
    ),
    /API doit être disponible/,
  );
});
test("a deployment exposing the export is never promoted", async () => {
  await assert.rejects(
    verifyDeployment(
      "https://example.vercel.app",
      get({
        "/api/export": { status: 200, body: "{}" },
      }),
    ),
    /Accès sans clé interdit/,
  );
});
test("a missing stylesheet blocks promotion", async () => {
  await assert.rejects(
    verifyDeployment(
      "https://example.vercel.app",
      get({
        "/_next/static/app.css": { status: 404, body: "" },
      }),
    ),
    /Ressource absente/,
  );
});
test("an active RSS feed or a SPA fallback at the retired URL blocks promotion", async () => {
  for (const body of ["<rss></rss>", "<html>Cahier de corpus</html>"])
    await assert.rejects(
      verifyDeployment(
        "https://example.vercel.app",
        get({ "/feed.xml": { status: 200, body } }),
      ),
      /flux RSS doit être supprimé/,
    );
  await assert.rejects(
    verifyDeployment(
      "https://example.vercel.app",
      get({ "/feed.xml": { status: 410, body: "<rss></rss>" } }),
    ),
    /Aucun contenu RSS/,
  );
});
