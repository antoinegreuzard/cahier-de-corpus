import { spawnSync } from "node:child_process";

const [backend = "node", suite] = process.argv.slice(2);
const performanceSuite = suite === "performance";
const result = spawnSync(
  process.execPath,
  ["node_modules/@playwright/test/cli.js", "test"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      E2E_BACKEND: backend,
      E2E_SUITE: performanceSuite ? "performance" : "",
      ...(performanceSuite
        ? { E2E_ADMIN_TOKEN: "", E2E_VIEWER_TOKEN: "", E2E_DATA_DIR: "" }
        : {}),
    },
  },
);
process.exit(result.status ?? 1);
