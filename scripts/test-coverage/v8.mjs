import path from "node:path";
import { MCR } from "monocart-coverage-reports";
import { canonicalPath, coverageDir } from "./scope.mjs";

export function v8Report(options = {}) {
  return MCR({
    name: "Lettre Maria — JavaScript / TypeScript",
    outputDir: path.join(coverageDir, "v8"),
    clean: false,
    logging: "error",
    entryFilter: (entry) =>
      !entry.url.includes("node_modules") &&
      ((Boolean(canonicalPath(entry.url)) &&
        !canonicalPath(entry.url).startsWith("worker/")) ||
        entry.url.includes("/.next/")),
    sourceFilter: (name) =>
      Boolean(canonicalPath(name)) &&
      !canonicalPath(name).startsWith("worker/"),
    sourcePath: (name, info) =>
      canonicalPath(info?.url || name) || canonicalPath(name) || name,
    // Never export generated wrappers or dependency sources in artifacts.
    outputFilter: (entry) =>
      Boolean(canonicalPath(entry.sourcePath)) &&
      !canonicalPath(entry.sourcePath).startsWith("worker/"),
    ...options,
  });
}
