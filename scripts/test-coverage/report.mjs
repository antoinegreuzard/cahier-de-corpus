import assert from "node:assert/strict";
import {
  readFile,
  readdir,
  writeFile,
  cp,
  mkdir,
  appendFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MCR } from "monocart-coverage-reports";
import coverageLibrary from "istanbul-lib-coverage";
import sourceMapLibrary from "istanbul-lib-source-maps";
import { SITE_NAME } from "../../shared/branding.ts";
import {
  root,
  coverageDir,
  groups,
  inventory,
  emptyTransformer,
  canonicalPath,
  compile,
  plainCoverage,
} from "./scope.mjs";
import { v8Report } from "./v8.mjs";
import {
  summarizeV8,
  validateBrowserCache,
  validateReport,
} from "./validate.mjs";
const { createCoverageMap } = coverageLibrary;
const { createSourceMapStore } = sourceMapLibrary;

const browsers = (
  await readFile(path.join(coverageDir, "browser-collections.jsonl"), "utf8")
)
  .trim()
  .split("\n")
  .map(JSON.parse);
validateBrowserCache(
  browsers,
  await readdir(path.join(coverageDir, "v8/.cache")),
);
for (const backend of ["node", "cloud"])
  assert.ok(
    browsers.some((b) => b.backend === backend && b.scripts > 0),
    `Mesure Chromium absente : ${backend}`,
  );
const v8 = v8Report({
  reports: ["v8", "v8-json", "json", "lcovonly"],
  all: {
    dir: ["src", "app", "lib", "server", "shared", "scripts"].map((f) =>
      path.join(root, f),
    ),
    filter: (file) => Boolean(canonicalPath(file)),
    transformer: emptyTransformer,
  },
});
for (const name of [
  "proxy.ts",
  "next.config.ts",
  "instrumentation-client.ts",
]) {
  const file = path.join(root, name);
  const { code, map } = compile(await readFile(file, "utf8"), file);
  await v8.add([
    {
      url: pathToFileURL(file).href,
      source: code,
      sourceMap: map,
      functions: [
        {
          functionName: "",
          ranges: [{ startOffset: 0, endOffset: code.length, count: 0 }],
          isBlockCoverage: true,
        },
      ],
    },
  ]);
}
assert.ok(
  (await readdir(path.join(coverageDir, "node-raw"))).some((f) =>
    f.endsWith(".json"),
  ),
  "Mesure Node absente.",
);
await v8.addFromDir(path.join(coverageDir, "node-raw"));
const result = await v8.generate();
assert.ok(result, "Rapport V8 absent.");
const node = createCoverageMap(
  JSON.parse(
    await readFile(path.join(coverageDir, "v8/coverage-final.json"), "utf8"),
  ),
);
const worker = createCoverageMap(
  JSON.parse(
    await readFile(path.join(coverageDir, "worker-baseline.json"), "utf8"),
  ),
);
const snapshots = await readdir(path.join(coverageDir, "worker-raw"));
assert.ok(snapshots.length > 0, "Mesure Worker absente.");
for (const file of snapshots)
  worker.merge(
    JSON.parse(
      await readFile(path.join(coverageDir, "worker-raw", file), "utf8"),
    ),
  );
const mapped = await createSourceMapStore().transformCoverage(worker);
for (const name of ["worker/index.ts", "worker/portable.ts"]) {
  const file = mapped.files().find((f) => canonicalPath(f) === name);
  assert.ok(
    file && mapped.fileCoverageFor(file).toSummary().functions.covered > 0,
    `Source non mesurée : ${name}`,
  );
}
const workerReport = MCR({
  name: `${SITE_NAME} — Worker Cloudflare`,
  outputDir: path.join(coverageDir, "worker"),
  reports: ["html", "json", "lcovonly"],
  logging: "error",
});
await workerReport.add(plainCoverage(mapped));
assert.ok(await workerReport.generate());
const summary = {};
for (const [name, prefixes] of Object.entries(groups)) {
  const selected = result.files.filter((file) => {
    const canonical = canonicalPath(file.sourcePath);
    assert.ok(
      canonical,
      `Source inattendue dans le rapport : ${file.sourcePath}`,
    );
    return prefixes.some((p) => canonical.startsWith(p));
  });
  assert.ok(selected.length > 0, `Groupe absent : ${name}`);
  // Keep the same line semantics as the primary V8 HTML/JSON report.
  // LCOV/Istanbul conversion counts statement starts rather than V8 line ranges.
  summary[name] = summarizeV8(selected);
}
summary.worker = {
  files: mapped.files().length,
  ...mapped.getCoverageSummary().toJSON(),
};
validateReport({
  files: [
    ...result.files.map((file) => file.sourcePath),
    ...mapped.files(),
  ].map(canonicalPath),
  expected: inventory(),
  summaries: summary,
  browser: browsers,
  workerSnapshots: snapshots.length,
});
for (const name of [
  "src/Reader.tsx",
  "lib/backend.ts",
  "proxy.ts",
  "server/app.ts",
]) {
  const file = node.files().find((f) => canonicalPath(f) === name);
  assert.ok(
    file && node.fileCoverageFor(file).toSummary().functions.covered > 0,
    `Source non mesurée : ${name}`,
  );
}
await writeFile(
  path.join(coverageDir, "summary.json"),
  JSON.stringify(summary, null, 2),
);
const labels = {
  interface: "Interface React (SSR et Chromium)",
  next: "Pages et rendu serveur Next.js",
  backend: "Backend Node",
  shared: "Modules partagés",
  scripts: "Scripts et livraison",
  worker: "Worker Cloudflare",
};
const markdown = [
  "## Couverture du code applicatif",
  "",
  "| Périmètre | Fichiers | Lignes | Branches | Fonctions |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...Object.entries(summary).map(
    ([key, s]) =>
      `| ${labels[key]} | ${s.files} | ${s.lines.pct} % | ${s.branches.pct} % | ${s.functions.pct} % |`,
  ),
  "",
  "Les fichiers jamais exécutés sont inclus. Mesure V8 pour Node/Next/Chromium, Istanbul pour les Workers Cloudflare historique et portable. Les rapports détaillés HTML et LCOV ne sont pas joints à l’exécution : lancer `npm run coverage:full` en local pour les consulter. Types seuls, styles, générateurs Python, dépendances, tests et instrumentation ne constituent pas du code applicatif JavaScript exécuté.",
  "",
].join("\n");
const published = path.join(coverageDir, "report");
await mkdir(published, { recursive: true });
for (const name of ["v8", "worker"])
  await cp(path.join(coverageDir, name), path.join(published, name), {
    recursive: true,
    filter: (source) => !source.split(path.sep).includes(".cache"),
  });
await writeFile(
  path.join(published, "summary.json"),
  JSON.stringify(summary, null, 2),
);
await writeFile(path.join(published, "summary.md"), markdown);
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown);
console.table(
  Object.fromEntries(
    Object.entries(summary).map(([key, s]) => [
      key,
      {
        files: s.files,
        lines: s.lines.pct,
        branches: s.branches.pct,
        functions: s.functions.pct,
      },
    ]),
  ),
);
