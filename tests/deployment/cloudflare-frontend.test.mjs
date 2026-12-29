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
  const outputDir =
    ".local/cloudflare-frontend/.cloudflare/output/v1/workers/default";
  const bundleDir = join(outputDir, "bundle");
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
        CAHIER_BACKEND_SERVICE: "corpus-api-fixture",
        CAHIER_PREVIOUS_NAMESPACE: "ancien",
        PUBLIC_APP_ORIGIN: appOrigin,
        CAHIER_BOTID_ENABLED: "true",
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
    await readFile(join(outputDir, "worker.config.json"), "utf8"),
  );
  assert.equal(config.name, "cahier-de-corpus-frontend");
  assert.deepEqual(config.compatibilityFlags, [
    "nodejs_compat",
    "fetch_redirect_error",
  ]);
  assert.deepEqual(config.assets, {
    htmlHandling: "none",
    notFoundHandling: "none",
    runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
  });
  const { ASSETS: assets, CAHIER_BACKEND: service, ...variables } = config.env;
  assert.deepEqual(assets, { type: "assets" });
  assert.deepEqual(service, { type: "worker", worker: "corpus-api-fixture" });
  assert.ok(Object.values(variables).every(({ type }) => type === "text"));
  const vars = Object.fromEntries(
    Object.entries(variables).map(([name, { value }]) => [name, value]),
  );
  assert.deepEqual(vars, {
    CAHIER_FRONTEND: "cloudflare",
    CAHIER_BACKEND_URL: apiOrigin,
    PUBLIC_APP_ORIGIN: appOrigin,
    CAHIER_PREVIOUS_NAMESPACE: "ancien",
  });
  const entry = join(bundleDir, config.manifest.mainModule);
  for (const transport of ["HTTPS", "service binding"])
    await t.test(transport, (fixture) =>
      checkFrontend(fixture, {
        appOrigin,
        apiOrigin,
        bundleDir,
        config,
        vars,
        entry,
        transport,
      }),
    );
});

async function checkFrontend(
  t,
  { appOrigin, apiOrigin, bundleDir, config, vars, entry, transport },
) {
  const requests = [];
  const receive = async (request) => {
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
            "set-cookie": "cahier_session=fixture; Path=/; Secure; HttpOnly",
          },
        },
      );
    }
    if (url.pathname === "/api/corpus/file") {
      assert.equal(request.headers.get("range"), "bytes=0-1");
      assert.equal(request.headers.get("cookie"), "cahier_session=fixture");
      return new Response("ab", {
        status: 206,
        headers: { "content-range": "bytes 0-1/4" },
      });
    }
    if (url.pathname === "/api/provider") {
      return Response.redirect("https://login.example.test/oauth", 302);
    }
    assert.equal(url.pathname, "/api/health");
    return Response.json({ status: "fixture" });
  };
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        entry,
        ...globSync(`${bundleDir}/**/*.js`).filter((path) => path !== entry),
      ].map((path) => ({ type: "ESModule", path })),
      modulesRoot: bundleDir,
      compatibilityDate: config.compatibilityDate,
      compatibilityFlags: config.compatibilityFlags,
      cf: false,
      bindings: vars,
      ...(transport === "service binding"
        ? {
            serviceBindings: { CAHIER_BACKEND: receive },
            outboundService: () =>
              assert.fail("backend leaked to public HTTPS"),
          }
        : { outboundService: receive }),
    }),
  );
  t.after(() => worker.dispose());

  const anonymous = await worker.dispatchFetch(`${appOrigin}/`);
  assert.equal(anonymous.status, 200);
  assert.match(anonymous.headers.get("cache-control"), /private.*no-store/);
  assert.match(anonymous.headers.get("content-security-policy"), /nonce-/);
  assert.match(await anonymous.text(), /Clé d’accès/);
  const upgraded = await worker.dispatchFetch(`${appOrigin}/`, {
    headers: { cookie: "ancien_session=fixture" },
  });
  assert.equal(upgraded.status, 200);
  await upgraded.text();
  assert.ok(
    requests.some(
      ({ path, cookie }) =>
        path === "/api/page-data" && cookie === "ancien_session=fixture",
    ),
  );
  const api = await worker.dispatchFetch(`${appOrigin}/api/health`);
  assert.deepEqual(await api.json(), { status: "fixture" });
  const login = await worker.dispatchFetch(`${appOrigin}/auth/key`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({ token: "local-test-key" }),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /cahier_session=fixture/);
  const reader = await worker.dispatchFetch(`${appOrigin}/`, {
    headers: { Cookie: "cahier_session=fixture" },
  });
  await reader.text();
  assert.deepEqual(
    requests.map(({ path }) => path),
    [
      "/api/page-data",
      "/api/page-data",
      "/api/health",
      "/api/session",
      "/api/page-data",
    ],
  );
  assert.equal(requests.at(-1).cookie, "cahier_session=fixture");
  const ranged = await worker.dispatchFetch(
    `${appOrigin}/api/corpus/file?path=fixture.txt&mode=download`,
    { headers: { range: "bytes=0-1", cookie: "cahier_session=fixture" } },
  );
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-range"), "bytes 0-1/4");
  assert.equal(await ranged.text(), "ab");
  if (transport === "service binding") {
    const redirect = await worker.dispatchFetch(`${appOrigin}/api/provider`, {
      redirect: "manual",
    });
    assert.equal(redirect.status, 302);
    assert.equal(
      redirect.headers.get("location"),
      "https://login.example.test/oauth",
    );
  }
}
