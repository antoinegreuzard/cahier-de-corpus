// Opt-in verification against private, untracked Library originals.
// Usage: node scripts/check-corpus-examples.mjs controle.json mirror/ report-dir/
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createCloud, inspectArchive } from "../tests/helpers/cloud.mjs";
import { isCorpusRoot } from "../shared/corpus.ts";
import { sha } from "../server/corpus.ts";

const [controlPath, mirrorPath, reportPath] = process.argv.slice(2);
assert.ok(
  controlPath && mirrorPath && reportPath,
  "control, mirror and report paths required",
);
const control = JSON.parse(await readFile(controlPath, "utf8"));
const root = resolve(mirrorPath),
  output = resolve(reportPath);
const originals = [];
const folderId = process.env.CAHIER_CORPUS_FOLDER_ID || "";
const folderPath = process.env.CAHIER_CORPUS_FOLDER_PATH?.trim() || "";
assert.match(folderId, /^[a-f0-9]{32}$/, "CAHIER_CORPUS_FOLDER_ID requis");
assert.ok(isCorpusRoot(folderPath), "CAHIER_CORPUS_FOLDER_PATH requis");
const libraryRoot = folderPath === "/" ? "/" : `${folderPath}/`;
for (const d of control.downloaded_library_files) {
  assert.deepEqual(d.metadata_before, d.metadata_after);
  const m = d.metadata_after;
  assert.ok(m.path.startsWith(libraryRoot));
  const path = m.path.slice(libraryRoot.length);
  const local = resolve(root, path);
  assert.ok(!relative(root, local).startsWith(".."));
  const bytes = await readFile(local);
  assert.equal(bytes.length, m.size_bytes);
  assert.equal(sha(bytes), d.sha256);
  originals.push({
    bytes,
    sha256: d.sha256,
    metadata: {
      libraryId: m.library_file_id,
      path,
      transportId: m.file_id,
      revision: m.version_id,
      bytes: bytes.length,
      modifiedAt: m.modified_at,
      mime: m.mime_type,
    },
  });
}
const manifest = {
  schema_version: 3,
  folder: { id: folderId, path: folderPath },
  complete: true,
  files: originals.map((o) => o.metadata),
};
// This is an eight-file isolated fixture, never sent to the real application.
const { mf, reader } = createCloud({
  outboundService: async (request) => {
    if (request.url.endsWith("/manifest")) return Response.json(manifest);
    const f = originals.find((o) =>
      request.url.endsWith("/" + o.metadata.libraryId),
    );
    return f ? new Response(f.bytes) : new Response(null, { status: 404 });
  },
});
let browser;
try {
  const base = String(await mf.ready);
  const ns = await mf.getDurableObjectNamespace("ARCHIVE");
  const stub = ns.get(ns.idFromName("cahier-de-corpus"));
  const started = await stub.corpusOperation("begin", {
    url: "https://fixtures.example.test/manifest",
  });
  assert.ok(started.run, JSON.stringify(started));
  const runId = started.run.id;
  for (const original of originals) {
    const result = await stub.corpusOperation("file", {
      runId,
      libraryId: original.metadata.libraryId,
      url: "https://fixtures.example.test/" + original.metadata.libraryId,
      sha256: original.sha256,
      metadataAfter: original.metadata,
    });
    assert.equal(result.received, true, JSON.stringify(result));
  }
  const committed = await stub.corpusOperation("commit", {
    runId,
    url: "https://fixtures.example.test/manifest",
  });
  assert.equal(committed.files, originals.length);
  const storage = await inspectArchive(mf);
  await storage.exec(
    "UPDATE corpus_runs SET release_at='2000-01-01T00:00:00Z'",
  );
  await stub.publishDue();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [],
    external = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith("data:"))
      external.push(r.url().split("?")[0]);
  });
  await page.goto(base);
  await page.getByLabel("Clé d’accès").fill(reader);
  await page.getByRole("button", { name: "Accéder au carnet" }).click();
  await expect(page.getByLabel("Clé d’accès")).toHaveCount(0);
  await page.getByRole("link", { name: "Tout le corpus", exact: true }).click();
  await expect(
    page.getByText(`${originals.length} fichiers dans le corpus publié.`),
  ).toBeVisible();
  await mkdir(output, { recursive: true });
  const atlases = [];
  for (const f of originals.filter((o) => o.metadata.path.endsWith(".html"))) {
    await page.goto(
      base + "#/corpus?path=" + encodeURIComponent(f.metadata.path),
    );
    const frame = page.frameLocator(".corpus-frame");
    await expect(frame.locator("img").first()).toBeVisible();
    await expect
      .poll(() =>
        frame
          .locator("img")
          .evaluateAll((images) =>
            images.every((i) => i.complete && i.naturalWidth > 0),
          ),
      )
      .toBe(true);
    const imageCount = await frame.locator("img").count();
    const styleCount = await frame.locator("style").count();
    assert.ok(styleCount > 0);
    atlases.push({ path: f.metadata.path, imageCount, styleCount });
    if (f.metadata.path.includes("RPA14")) {
      await page.screenshot({
        path: join(output, "atlas-rpa14.png"),
        fullPage: true,
      });
      await frame
        .locator('a[data-cahier-path$="bilan_RPA14_COMP_DIFF_13.md"]')
        .click();
      await expect(page.locator("article.markdown")).toBeVisible();
      await page.goto(
        base + "#/corpus?path=" + encodeURIComponent(f.metadata.path),
      );
      await frame
        .locator('a[data-cahier-path$="protocole_COMP_DIFF_RPA14_13.json"]')
        .click();
      await expect(
        page.getByText("Pièce présente dans une archive :"),
      ).toBeVisible();
      await page
        .locator('a[href*="&member=protocole_COMP_DIFF_RPA14_13.json"]')
        .click();
      await expect(page.locator(".corpus-code")).toContainText("RPA14");
      await expect(
        page.getByText(/Ce n’est pas un fichier individuel/),
      ).toBeVisible();
      await page.screenshot({
        path: join(output, "protocole-archive.png"),
        fullPage: true,
      });
    }
  }
  for (const f of originals) {
    const response = await page.request.get(
      base +
        "api/corpus/file?" +
        new URLSearchParams({ path: f.metadata.path, mode: "download" }),
    );
    assert.equal(response.status(), 200);
    assert.equal(sha(await response.body()), f.sha256);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  const report = {
    checkedAt: new Date().toISOString(),
    environment: "isolated Miniflare SQLite DO + Chromium",
    productionChanged: false,
    files: originals.map((o) => ({ ...o.metadata, sha256: o.sha256 })),
    atlases,
    protocolArchiveFallback: true,
    originalDownloadsByteIdentical: true,
    browserErrors: errors,
    externalRequests: external,
  };
  await writeFile(
    join(output, "verification.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      files: originals.length,
      atlases,
      protocolArchiveFallback: true,
      report: join(output, "verification.json"),
    }),
  );
} finally {
  await browser?.close();
  await mf.dispose();
}
