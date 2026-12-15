import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { coverageDir, root } from "./scope.mjs";

assert.ok(!process.env.VERCEL, "La couverture s’exécute uniquement en test.");
rmSync(coverageDir, { recursive: true, force: true });
mkdirSync(coverageDir, { recursive: true });
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/TOKEN|SECRET|PASSWORD|^E2E_|^NODE_V8_COVERAGE$/.test(key),
  ),
);
env.CAHIER_COVERAGE = "true";
env.NEXT_TELEMETRY_DISABLED = "1";
env.WRANGLER_SEND_METRICS = "false";
function run(command, args, collect = false, worker = false) {
  console.log(`\nCouverture : ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...env,
      ...(collect
        ? { NODE_V8_COVERAGE: path.join(coverageDir, "node-raw") }
        : {}),
      CAHIER_WORKER_COVERAGE: worker ? "true" : "false",
    },
  });
  assert.equal(result.status, 0, `Échec : ${command} ${args.join(" ")}`);
}
run("npm", ["run", "test:coverage"], true);
run("npm", ["run", "build:test"]);
run("npm", ["run", "build:cloud"]);
// The exact clean bundle later uploaded for PR previews is also tested.
run("npm", ["run", "test:cloud"]);
run(process.execPath, ["scripts/test-coverage/worker-build.mjs"]);
run("npm", ["run", "test:cloud"], false, true);
run("npm", ["run", "test:e2e"], true);
run("npm", ["run", "test:e2e:cloud"], true, true);
run("npm", ["run", "test:deployment"], true);
run(process.execPath, ["scripts/test-coverage/report.mjs"]);
