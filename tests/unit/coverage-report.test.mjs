import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { SourceMap } from "node:module";
import { MCR } from "monocart-coverage-reports";
import coverageLibrary from "istanbul-lib-coverage";
import {
  canonicalPath,
  compile,
  emptyTransformer,
  inventory,
  plainCoverage,
} from "../../scripts/test-coverage/scope.mjs";
import {
  summarizeV8,
  validateBrowserCache,
  validateReport,
} from "../../scripts/test-coverage/validate.mjs";

test("the summary preserves native V8 line ranges, includes unexecuted files and weights by executable totals", () => {
  const file = (total, covered) => ({
    summary: Object.fromEntries(
      ["lines", "branches", "functions", "statements"].map((key) => [
        key,
        { total, covered },
      ]),
    ),
  });
  const summary = summarizeV8([file(10, 10), file(90, 0), file(0, 0)]);
  assert.equal(summary.files, 3);
  assert.deepEqual(summary.lines, {
    total: 100,
    covered: 10,
    skipped: 0,
    pct: 10,
  });
  assert.equal(summarizeV8([file(3, 2)]).branches.pct, 66.67);
});

test("coverage transforms preserve original TS/TSX positions and do not remove unused functions", () => {
  for (const extension of ["ts", "tsx"]) {
    const filename = path.resolve(`unused.${extension}`);
    const source = [
      "// Observation synthétique : éàê",
      "type Label = string;",
      "export function unused(label: Label) {",
      '  throw new Error("repère");',
      "}",
      ...(extension === "tsx"
        ? ["export function View() { return <span>inutilisé</span>; }"]
        : []),
    ].join("\n");
    const { code, map } = compile(source, filename);
    assert.match(code, /function unused/);
    assert.doesNotMatch(code, /type Label/);
    assert.deepEqual(map.sources, [filename]);
    assert.deepEqual(map.sourcesContent, [source]);
    const lines = code.split("\n");
    const index = lines.findIndex((line) => line.includes("throw new Error"));
    assert.ok(index >= 0);
    const original = new SourceMap(map).findEntry(
      index,
      lines[index].indexOf("throw"),
    );
    assert.equal(original.originalSource, filename);
    assert.equal(original.originalLine, 3);
    assert.equal(original.originalColumn, 2);
    if (extension === "tsx") {
      assert.match(code, /react\/jsx-runtime/);
      assert.match(code, /function View/);
    }
  }
});

test("coverage source maps are restricted to local tests and rejected on Vercel", () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/TOKEN|SECRET|PASSWORD|^VERCEL|^CAHIER_/.test(key),
    ),
  );
  env.CAHIER_BACKEND_URL = "https://test-backend.workers.dev";
  function config(extra) {
    return spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import config from "./next.config.ts"; console.log(JSON.stringify(config));',
      ],
      { env: { ...env, ...extra }, encoding: "utf8" },
    );
  }
  const normal = config({ CAHIER_COVERAGE: "false", VERCEL: "1" });
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(
    JSON.parse(normal.stdout).productionBrowserSourceMaps,
    undefined,
  );
  const local = config({ CAHIER_COVERAGE: "true" });
  assert.equal(local.status, 0, local.stderr);
  assert.equal(JSON.parse(local.stdout).productionBrowserSourceMaps, true);
  assert.equal(JSON.parse(local.stdout).experimental.serverSourceMaps, true);
  const deployment = config({ CAHIER_COVERAGE: "true", VERCEL: "1" });
  assert.notEqual(deployment.status, 0);
  assert.match(deployment.stderr, /ne doivent jamais être déployées/);
});

test("coverage recognizes Webpack and Node paths while explicitly including SSR, browser, shared code, Worker and scripts", () => {
  assert.equal(
    canonicalPath("webpack://_N_E/./src/Reader.tsx?layer=app-pages-browser"),
    "src/Reader.tsx",
  );
  assert.equal(
    canonicalPath("file:///checkout/lib/backend.ts"),
    "lib/backend.ts",
  );
  assert.equal(
    canonicalPath("webpack://_N_E/./node_modules/vendor.js"),
    undefined,
  );
  const files = inventory();
  for (const file of [
    "app/page.tsx",
    "src/Shell.tsx",
    "lib/backend.ts",
    "proxy.ts",
    "worker/index.ts",
    "worker/mcp.ts",
    "worker/portable.ts",
    "shared/navigation.ts",
    "server/index.ts",
    "scripts/promotion.ts",
  ])
    assert.ok(files.includes(file), file);
  assert.ok(
    !files.some(
      (f) =>
        f.includes("node_modules") ||
        f.includes("test-coverage") ||
        f.endsWith(".d.ts"),
    ),
  );
});

test("missing collectors, omitted unexecuted files or empty metrics cannot produce a successful coverage report", () => {
  const collected = [{ scripts: 1, cacheId: "sample" }];
  validateBrowserCache(collected, ["coverage-sample.json"]);
  assert.throws(() => validateBrowserCache(collected, []));
  assert.throws(() => validateBrowserCache([{ scripts: 1 }], []));
  const metric = { pct: 50, total: 2 };
  const valid = {
    files: ["used.ts", "untested.ts"],
    expected: ["used.ts", "untested.ts"],
    summaries: {
      frontend: {
        files: 2,
        lines: metric,
        branches: metric,
        functions: metric,
      },
    },
    browser: [
      { backend: "node", scripts: 1 },
      { backend: "cloud", scripts: 1 },
    ],
    workerSnapshots: 1,
  };
  validateReport(valid);
  for (const change of [
    { files: ["used.ts"] },
    { files: [...valid.files, "foreign.ts"] },
    { browser: [] },
    { browser: [{ backend: "node", scripts: 1 }] },
    { workerSnapshots: 0 },
    {
      summaries: {
        frontend: {
          files: 1,
          lines: { pct: 100, total: 0 },
          branches: metric,
          functions: metric,
        },
      },
    },
  ])
    assert.throws(() => validateReport({ ...valid, ...change }));
});

test("unexecuted TypeScript and TSX files remain in the report with zero function coverage", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cahier-coverage-contract-"));
  try {
    await writeFile(
      path.join(dir, "unused.ts"),
      "export function unused(value: boolean): string { return value ? 'oui' : 'non'; }\n",
    );
    await writeFile(
      path.join(dir, "unused.tsx"),
      "export function Unused({ name }: { name: string }) { return <span>{name}</span>; }\n",
    );
    const report = MCR({
      outputDir: path.join(dir, "report"),
      reports: ["json"],
      logging: "error",
      all: {
        dir: [dir],
        filter: (file) => /unused\.tsx?$/.test(file),
        transformer: emptyTransformer,
      },
    });
    const result = await report.generate();
    assert.ok(result);
    assert.equal(result.files.length, 2);
    for (const file of result.files) {
      assert.equal(file.summary.functions.covered, 0);
      assert.ok(file.summary.functions.total > 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Worker report receives plain Istanbul data and keeps its counters", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cahier-coverage-worker-"));
  try {
    const file = path.join(dir, "used.js");
    await writeFile(file, "export const used = 1;\n");
    const map = coverageLibrary.createCoverageMap({
      [file]: {
        path: file,
        statementMap: {
          0: { start: { line: 1, column: 0 }, end: { line: 1, column: 22 } },
        },
        fnMap: {},
        branchMap: {},
        s: { 0: 3 },
        f: {},
        b: {},
      },
    });
    const data = plainCoverage(map);
    assert.equal(Object.getPrototypeOf(data[file]), Object.prototype);
    const outputDir = path.join(dir, "report");
    const report = MCR({ outputDir, reports: ["json"], logging: "error" });
    await report.add(data);
    assert.ok(await report.generate());
    const [entry] = Object.values(
      JSON.parse(
        await readFile(path.join(outputDir, "coverage-final.json"), "utf8"),
      ),
    );
    assert.deepEqual(entry.s, { 0: 3 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
