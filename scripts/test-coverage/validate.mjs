import assert from "node:assert/strict";

export function validateBrowserCache(collections, cacheFiles) {
  for (const collection of collections.filter((item) => item.scripts > 0))
    assert.ok(
      collection.cacheId &&
        cacheFiles.includes(`coverage-${collection.cacheId}.json`),
      "Mesures Chromium absentes ou déjà consommées : relancer coverage:full.",
    );
}

export function summarizeV8(files) {
  const summary = { files: files.length };
  for (const metric of ["lines", "branches", "functions", "statements"]) {
    const total = files.reduce(
      (sum, file) => sum + file.summary[metric].total,
      0,
    );
    const covered = files.reduce(
      (sum, file) => sum + file.summary[metric].covered,
      0,
    );
    summary[metric] = {
      total,
      covered,
      skipped: 0,
      pct: total ? Number(((covered / total) * 100).toFixed(2)) : 100,
    };
  }
  return summary;
}

export function validateReport({
  files,
  expected,
  summaries,
  browser,
  workerSnapshots,
}) {
  assert.ok(workerSnapshots > 0, "La collecte Worker est absente.");
  for (const backend of ["node", "cloud"])
    assert.ok(
      browser.some((b) => b.backend === backend && b.scripts > 0),
      `La collecte Chromium ${backend} est absente.`,
    );
  assert.deepEqual(
    [...new Set(files)].sort(),
    [...expected].sort(),
    "Le rapport doit inclure tous les fichiers du périmètre, y compris ceux jamais exécutés.",
  );
  for (const [name, summary] of Object.entries(summaries)) {
    assert.ok(summary.files > 0, `Périmètre vide : ${name}`);
    for (const metric of ["lines", "branches", "functions"])
      assert.ok(
        Number.isFinite(summary[metric].pct) && summary[metric].total > 0,
        `Mesure absente : ${name}/${metric}`,
      );
  }
}
