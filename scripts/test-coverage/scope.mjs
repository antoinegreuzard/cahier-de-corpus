import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const coverageDir = path.join(root, "coverage");
export const groups = {
  interface: ["src/"],
  next: [
    "app/",
    "lib/",
    "proxy.ts",
    "next.config.ts",
    "instrumentation-client.ts",
  ],
  backend: ["server/"],
  shared: ["shared/"],
  scripts: ["scripts/"],
};
export function inventory() {
  const files = [];
  for (const dir of [
    "src",
    "app",
    "lib",
    "server",
    "shared",
    "scripts",
    "worker",
  ]) {
    for (const file of readdirSync(path.join(root, dir), { recursive: true })) {
      const name = `${dir}/${file}`.replaceAll("\\", "/");
      if (
        /\.(?:[cm]?js|tsx?)$/.test(name) &&
        !name.endsWith(".d.ts") &&
        !name.split("/").includes("node_modules") &&
        !name.startsWith("scripts/test-coverage/")
      )
        files.push(name);
    }
  }
  return [
    ...files,
    "proxy.ts",
    "next.config.ts",
    "instrumentation-client.ts",
  ].sort();
}
// Monocart embarque sa propre copie d'Istanbul : il ne reconnaît pas les objets
// de la nôtre et n'accepte que leurs données.
export function plainCoverage(map) {
  return JSON.parse(JSON.stringify(map));
}
let knownFiles;
export function canonicalPath(value) {
  const normalized = decodeURIComponent(value)
    .replaceAll("\\", "/")
    .replace(/[?#].*$/, "")
    .replaceAll("/./", "/");
  knownFiles ||= inventory();
  return knownFiles.find(
    (name) => normalized === name || normalized.endsWith(`/${name}`),
  );
}
export function compile(source, filename) {
  const { code, map: sourceMap } = transformSync(source, {
    sourcefile: filename,
    loader: filename.endsWith(".tsx")
      ? "tsx"
      : /\.tsx?$/.test(filename)
        ? "ts"
        : "js",
    target: "es2022",
    format: "esm",
    jsx: "automatic",
    treeShaking: false,
    sourcemap: "external",
    sourcesContent: true,
  });
  const map = JSON.parse(sourceMap);
  map.sources = [path.resolve(root, filename)];
  map.sourcesContent = [source];
  return { code, map };
}
export function emptyTransformer(entry) {
  const filename = fileURLToPath(entry.url);
  const result = compile(readFileSync(filename, "utf8"), filename);
  entry.source = result.code;
  entry.sourceMap = result.map;
}
