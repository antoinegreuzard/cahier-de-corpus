import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { backendOrigin } from "../../shared/backend.ts";

test("Next uses external API rewrites, no API functions and dynamic private pages", async () => {
  const routes = JSON.parse(
    await readFile(".next/routes-manifest.json", "utf8"),
  );
  assert.ok(
    routes.rewrites.beforeFiles.some(
      (r) =>
        r.source === "/api/:path*" && r.destination.endsWith("/api/:path*"),
    ),
  );
  assert.ok(routes.rewrites.beforeFiles.some((r) => r.source === "/feed.xml"));
  const pages = JSON.parse(
    await readFile(".next/server/app-paths-manifest.json", "utf8"),
  );
  for (const page of [
    "/page",
    "/documents/page",
    "/documents/[id]/page",
    "/corpus/page",
    "/historique/page",
    "/journal/page",
    "/administration/page",
  ])
    assert.ok(pages[page]);
  assert.ok(pages["/auth/key/route"]);
  assert.ok(pages["/auth/admin-key/route"]);
  assert.ok(
    routes.rewrites.beforeFiles.some((r) =>
      r.destination.endsWith("/v1/challenge"),
    ),
  );
  assert.ok(!Object.keys(pages).some((p) => p.startsWith("/api/")));
  const prerender = JSON.parse(
    await readFile(".next/prerender-manifest.json", "utf8"),
  );
  assert.deepEqual(
    Object.keys(prerender.routes).filter((p) => !p.startsWith("/_")),
    [],
  );
});
test("backend origin rejects paths, credentials, insecure remote hosts and local origins in production", () => {
  for (const url of [
    "",
    "http://host.workers.dev",
    "https://example.com",
    "https://host.workers.dev/path",
    "https://user:password@host.workers.dev",
    "http://127.0.0.1:3101",
  ])
    assert.throws(() => backendOrigin(url));
  assert.equal(
    backendOrigin("https://example.workers.dev"),
    "https://example.workers.dev",
  );
  assert.equal(
    backendOrigin("http://127.0.0.1:3101", true),
    "http://127.0.0.1:3101",
  );
});
