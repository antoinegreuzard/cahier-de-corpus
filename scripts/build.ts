import { spawnSync } from "node:child_process";
const test = process.argv.includes("--test");
const port = test ? 3101 : Number(process.env.API_PORT || 3001);
const backend =
  process.env.CAHIER_BACKEND_URL ||
  process.env.MARIA_BACKEND_URL ||
  `http://127.0.0.1:${port}`;
const result = spawnSync(
  process.execPath,
  ["node_modules/next/dist/bin/next", "build", "--webpack"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      MARIA_BACKEND_URL: backend,
      ...(test
        ? { PUBLIC_APP_ORIGIN: "https://cahier-de-corpus.example.test" }
        : {}),
      MARIA_LOCAL_BACKEND: backend.startsWith("http://127.0.0.1:")
        ? "true"
        : "false",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
);
process.exit(result.status ?? 1);
