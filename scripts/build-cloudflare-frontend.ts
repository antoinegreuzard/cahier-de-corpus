import { spawnSync } from "node:child_process";
import { mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const buildDirectory = join(root, ".local", "cloudflare-frontend");
mkdirSync(buildDirectory, { recursive: true });
// The Cloudflare plugin reads cloudflare.config.ts from Vite's root and writes
// its Build Output there. Keep both out of the application's root, which holds
// the Wrangler config of the API.
for (const name of [
  "app",
  "instrumentation-client.ts",
  "lib",
  "next.config.ts",
  "package.json",
  "proxy.ts",
  "public",
  "shared",
  "src",
  "tsconfig.json",
  "worker",
  "cloudflare.frontend.config.ts",
]) {
  const source = join(root, name);
  const target = join(
    buildDirectory,
    name === "cloudflare.frontend.config.ts" ? "cloudflare.config.ts" : name,
  );
  try {
    symlinkSync(source, target);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      readlinkSync(target) !== source
    )
      throw error;
  }
}

const result = spawnSync(
  process.execPath,
  [
    join(root, "node_modules/vite/bin/vite.js"),
    "build",
    "--config",
    join(root, "vite.config.cloudflare.ts"),
  ],
  { cwd: buildDirectory, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
