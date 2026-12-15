import { spawnSync } from "node:child_process";
import { mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const buildDirectory = join(root, ".local", "cloudflare-frontend");
mkdirSync(buildDirectory, { recursive: true });
// Vite writes an implicit Wrangler deployment config under its project root.
// Keep it out of the application's root, where it could shadow the API config.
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
  "wrangler.frontend.jsonc",
]) {
  const source = join(root, name);
  const target = join(buildDirectory, name);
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
