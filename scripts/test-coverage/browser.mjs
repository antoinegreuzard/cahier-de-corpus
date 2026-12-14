import assert from "node:assert/strict";
import { readFile, appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { root, coverageDir, canonicalPath } from "./scope.mjs";
import { v8Report } from "./v8.mjs";

export async function collectBrowser(page) {
  const entries = await page.coverage.stopJSCoverage();
  const scripts = [];
  for (const entry of entries) {
    const url = new URL(entry.url);
    if (
      url.origin !== "http://127.0.0.1:3100" ||
      !url.pathname.startsWith("/_next/static/") ||
      !url.pathname.endsWith(".js")
    )
      continue;
    const file = path.resolve(
      root,
      ".next",
      decodeURIComponent(url.pathname.slice("/_next/".length)),
    );
    assert.ok(file.startsWith(path.join(root, ".next/static/")));
    // Chromium can discard a script before its source is retrieved on navigation.
    // Read only the exact local build file identified by that hashed URL.
    const source = entry.source ?? (await readFile(file, "utf8"));
    // Next emits empty route-registration chunks without source maps.
    if (!source.includes("sourceMappingURL=")) continue;
    const map = JSON.parse(await readFile(`${file}.map`, "utf8"));
    if (!map.sources.some((name) => canonicalPath(name))) continue;
    scripts.push({
      ...entry,
      source,
      url: pathToFileURL(file).href,
      sourceMap: map,
    });
  }
  // A test may disable JavaScript; other tests must still provide real data.
  const collected = scripts.length ? await v8Report().add(scripts) : undefined;
  await appendFile(
    path.join(coverageDir, "browser-collections.jsonl"),
    `${JSON.stringify({ backend: process.env.E2E_BACKEND || "node", scripts: scripts.length, cacheId: collected?.id })}\n`,
  );
}
