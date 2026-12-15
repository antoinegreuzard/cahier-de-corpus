import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, symlink, rm } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createInstrumenter } from "istanbul-lib-instrument";
import { root, coverageDir, inventory, compile } from "./scope.mjs";

assert.equal(
  process.env.CAHIER_COVERAGE,
  "true",
  "Construction réservée aux tests de couverture.",
);
assert.ok(!process.env.VERCEL, "Instrumentation interdite sur Vercel.");
const dir = path.join(root, ".local/coverage-src");
await rm(dir, { recursive: true, force: true });
await mkdir(path.join(dir, "worker"), { recursive: true });
for (const name of ["server", "shared", "scripts"])
  await symlink(path.join(root, name), path.join(dir, name), "dir");
const baseline = {};
for (const name of inventory().filter((f) => f.startsWith("worker/"))) {
  const file = path.join(root, name);
  const { code, map } = compile(await readFile(file, "utf8"), file);
  const instrument = createInstrumenter({
    esModules: true,
    coverageGlobalScope: "globalThis",
    coverageGlobalScopeFunc: false,
    produceSourceMap: true,
  });
  const instrumented = instrument.instrumentSync(code, file, map);
  baseline[file] = instrument.lastFileCoverage();
  await writeFile(path.join(dir, name), instrumented);
}
await writeFile(
  path.join(coverageDir, "worker-baseline.json"),
  JSON.stringify(baseline),
);
const result = spawnSync(
  process.execPath,
  [
    "node_modules/wrangler/bin/wrangler.js",
    "deploy",
    ".local/coverage-src/worker/index.ts",
    "--dry-run",
    "--config",
    "wrangler.jsonc",
    "--outdir",
    ".local/coverage-worker",
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
      XDG_CONFIG_HOME:
        process.env.XDG_CONFIG_HOME || "/tmp/cahier-cloud-config",
    },
  },
);
assert.equal(result.status, 0, "Échec de construction du Worker instrumenté.");
const clean = await readFile(
  path.join(root, ".local/worker-bundle/index.js"),
  "utf8",
);
assert.ok(
  !clean.includes("__coverage__"),
  "Le Worker livré doit rester sans instrumentation.",
);
