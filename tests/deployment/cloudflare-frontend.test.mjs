import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

test("the separate Cloudflare frontend renders private pages and sends login and API traffic to the configured backend", async (t) => {
  const appOrigin = "https://archives.example.test";
  const apiOrigin = "https://api-archives.example.test";
  const bundleDir = ".local/cloudflare-frontend/dist/server";
  const rootRedirect = ".wrangler/deploy/config.json";
  const existingRedirect = () =>
    readFile(rootRedirect, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  const originalRedirect = await existingRedirect();
  const logs = await mkdtemp(join(tmpdir(), "cahier-cloudflare-frontend-"));
  t.after(() => rm(logs, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    ["scripts/build-cloudflare-frontend.ts"],
    {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        VERCEL_ENV: "",
        CAHIER_BACKEND_URL: apiOrigin,
        PUBLIC_APP_ORIGIN: appOrigin,
        MARIA_BOTID_ENABLED: "true",
        WRANGLER_LOG_PATH: logs,
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /api\.vercel\.com\/bot-protection/);
  assert.equal(await existingRedirect(), originalRedirect);
  const config = JSON.parse(
    await readFile(join(bundleDir, "wrangler.json"), "utf8"),
  );
  const entry = join(bundleDir, config.main);
  const requests = [];
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        entry,
        ...globSync(`${bundleDir}/**/*.js`).filter((path) => path !== entry),
      ].map((path) => ({ type: "ESModule", path })),
      modulesRoot: bundleDir,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      cf: false,
      bindings: config.vars,
      outboundService: async (request) => {
        const url = new URL(request.url);
        assert.equal(url.origin, apiOrigin);
        requests.push({
          path: url.pathname,
          cookie: request.headers.get("cookie"),
        });
        if (url.pathname === "/api/page-data")
          return Response.json({ access: { allowed: false }, seeds: {} });
        if (url.pathname === "/api/session") {
          assert.deepEqual(await request.json(), { token: "local-test-key" });
          return Response.json(
            { authenticated: true },
            {
              headers: {
                "set-cookie": "maria_session=fixture; Path=/; Secure; HttpOnly",
              },
            },
          );
        }
        assert.equal(url.pathname, "/api/health");
        return Response.json({ status: "fixture" });
      },
    }),
  );
  t.after(() => worker.dispose());

  const anonymous = await worker.dispatchFetch(`${appOrigin}/`);
  assert.equal(anonymous.status, 200);
  assert.match(anonymous.headers.get("cache-control"), /private.*no-store/);
  assert.match(anonymous.headers.get("content-security-policy"), /nonce-/);
  assert.match(await anonymous.text(), /Clé d’accès/);
  const api = await worker.dispatchFetch(`${appOrigin}/api/health`);
  assert.deepEqual(await api.json(), { status: "fixture" });
  const login = await worker.dispatchFetch(`${appOrigin}/auth/key`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({ token: "local-test-key" }),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /maria_session=fixture/);
  const reader = await worker.dispatchFetch(`${appOrigin}/`, {
    headers: { Cookie: "maria_session=fixture" },
  });
  await reader.text();
  assert.deepEqual(
    requests.map(({ path }) => path),
    ["/api/page-data", "/api/health", "/api/session", "/api/page-data"],
  );
  assert.equal(requests.at(-1).cookie, "maria_session=fixture");
});
