import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { ESLint } from "eslint";

const require = createRequire(import.meta.url);
const {
  getTypeScriptPackageInfo,
  runTypeScriptCli,
} = require("next/dist/lib/typescript/runTypeScriptCli");

test("Next resolves the native TypeScript 7 compiler and rejects real type errors", async (t) => {
  const root = process.cwd();
  const compiler = getTypeScriptPackageInfo(root);
  const { devDependencies } = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  assert.match(compiler.version, /^7\./);
  assert.equal(compiler.version, devDependencies.typescript);
  assert.equal(compiler.apiPath, undefined);
  const directory = await mkdtemp(path.join(tmpdir(), "cahier-ts7-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "fixture.ts");
  const check = () =>
    runTypeScriptCli({
      cwd: root,
      tscPath: compiler.tscPath,
      args: ["--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", file],
      captureOutput: true,
    });
  await writeFile(file, 'export const value: string = "fictif";\n');
  const valid = await check();
  assert.equal(valid.exitCode, 0, valid.stdout + valid.stderr);
  await writeFile(file, "export const value: string = 123;\n");
  const invalid = await check();
  assert.notEqual(invalid.exitCode, 0);
  assert.match(invalid.stdout + invalid.stderr, /TS2322/);
});

test("ESLint 10 and its API helper stay on TypeScript 6 while lint rules remain active", async () => {
  assert.match(ESLint.version, /^10\./);
  const lintRequire = createRequire(
    new URL("../../scripts/eslint/index.mjs", import.meta.url),
  );
  // La version déclarée doit être celle utilisée : sinon npm peut remonter
  // typescript-eslint à la racine, à côté de TypeScript 7 qu'il refuse.
  const { devDependencies } = lintRequire("./package.json");
  assert.match(devDependencies.typescript, /^6\./);
  assert.equal(lintRequire("typescript").version, devDependencies.typescript);
  for (const name of ["ts-api-utils", "typescript-eslint"]) {
    const { version } = createRequire(lintRequire.resolve(name))("typescript");
    assert.equal(version, devDependencies.typescript, name);
  }
  const eslint = new ESLint();
  for (const directory of ["src", "app", "lib"]) {
    const filePath = `${directory}/ToolchainFixture.tsx`;
    const [valid] = await eslint.lintText(
      'import { Card } from "./card"; export const Screen = () => <Card />;',
      { filePath },
    );
    assert.deepEqual(valid.messages, [], filePath);
    const [invalid] = await eslint.lintText(
      'import { useEffect, useState } from "react"; export function Screen({ enabled }: { enabled: boolean }) { const unused = 1; useEffect(() => { console.log(enabled); }, []); if (enabled) useState(0); return null; }',
      { filePath },
    );
    for (const rule of [
      "@typescript-eslint/no-unused-vars",
      "react-hooks/rules-of-hooks",
      "react-hooks/exhaustive-deps",
    ])
      assert.ok(
        invalid.messages.some((m) => m.ruleId === rule && m.severity === 2),
        `${filePath}: ${rule}`,
      );
  }
  const [jsx] = await eslint.lintText(
    'import { Card } from "./card"; export const Screen = () => <Card />;',
    { filePath: "src/ToolchainFixture.jsx" },
  );
  assert.deepEqual(jsx.messages, []);
});
