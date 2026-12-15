import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditSource,
  prepareAudit,
  subscriptionEnvironment,
} from "../../scripts/prepare-security-audit.mjs";

test("Deepsec receives only source files and preserves network controls while excluding production and API credentials", (t) => {
  for (const file of [
    ".local/admin-token",
    ".env",
    "corpus/source.md",
    "backups/site.zip",
    "tests/fixture.pdf",
    "server/.secret.ts",
    "scripts/eslint/node_modules/typescript/lib/typescript.js",
    "../server/auth.ts",
    "/server/auth.ts",
    "server\\auth.ts",
    "public/source.html",
    ".github/workflows/.secret.yml",
    ".github/workflows/private.env",
  ])
    assert.equal(auditSource(file), false, file);
  for (const file of [
    "server/app.ts",
    "lib/backend.ts",
    "worker/index.ts",
    "src/Admin.tsx",
    "tests/api.test.mjs",
    "scripts/deploy.ts",
    "package-lock.json",
    "scripts/eslint/package.json",
    "scripts/eslint/index.mjs",
    ".github/workflows/ci.yml",
    ".github/workflows/deepsec.yaml",
  ])
    assert.equal(auditSource(file), true, file);
  const input = {
    CODEX_SANDBOX_NETWORK_DISABLED: "1",
    HTTPS_PROXY: "http://proxy.test",
    NODE_EXTRA_CA_CERTS: "/test/ca",
    CAHIER_ADMIN_TOKEN: "fixture",
    CAHIER_DATABASE_URL: "fixture",
    CORPUS_GOOGLE_CREDENTIALS: "fixture",
    CLOUDFLARE_API_TOKEN: "fixture",
    VERCEL_TOKEN: "fixture",
    GH_TOKEN: "fixture",
    GITHUB_TOKEN: "fixture",
    NPM_TOKEN: "fixture",
    GOOGLE_CLIENT_SECRET: "fixture",
    DATA_DIR: "/fixture/private-data",
    LIBRARY_DIR: "/fixture/private-library",
  };
  assert.deepEqual(subscriptionEnvironment(input), {
    CODEX_SANDBOX_NETWORK_DISABLED: "1",
    HTTPS_PROXY: "http://proxy.test",
    NODE_EXTRA_CA_CERTS: "/test/ca",
  });
  for (const key of [
    "OPENAI_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "AI_GATEWAY_API_KEY",
  ])
    assert.throws(
      () => subscriptionEnvironment({ [key]: "fixture" }),
      /clé API/,
    );
  const root = mkdtempSync(path.join(tmpdir(), "cahier-audit-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "server"));
  writeFileSync(
    path.join(root, "server/app.ts"),
    "export const safe = true;\n",
  );
  writeFileSync(path.join(root, ".env"), "secret fixture");
  symlinkSync(path.join(root, ".env"), path.join(root, "server/link.ts"));
  const result = prepareAudit(root, [
    "server/app.ts",
    ".env",
    "server/link.ts",
  ]);
  t.after(() => rmSync(result.directory, { recursive: true, force: true }));
  assert.equal(result.files, 1);
  assert.equal(
    readFileSync(path.join(result.target, "server/app.ts"), "utf8"),
    "export const safe = true;\n",
  );
  assert.deepEqual(
    JSON.parse(
      readFileSync(path.join(result.directory, "sources.json"), "utf8"),
    ).files,
    ["server/app.ts"],
  );
});

test("the launcher pins the verified ChatGPT model and keeps the local route, serial execution and ten-minute limit", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "cahier-audit-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(
    path.join(bin, "codex"),
    '#!/usr/bin/env node\nconsole.log("Logged in using ChatGPT");\n',
    { mode: 0o700 },
  );
  writeFileSync(
    path.join(bin, "npx"),
    `#!/usr/bin/env node
console.log(JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  productionKeys: Object.keys(process.env).filter(key => /^(CAHIER_|CLOUDFLARE_|VERCEL_)/.test(key)),
  networkControl: process.env.CODEX_SANDBOX_NETWORK_DISABLED,
}));
`,
    { mode: 0o700 },
  );
  const output = execFileSync(
    process.execPath,
    [
      fileURLToPath(
        new URL("../../scripts/prepare-security-audit.mjs", import.meta.url),
      ),
      "--run",
    ],
    {
      encoding: "utf8",
      env: {
        PATH: [bin, path.dirname(process.execPath), process.env.PATH].join(
          path.delimiter,
        ),
        CODEX_SANDBOX_NETWORK_DISABLED: "1",
        CAHIER_ADMIN_TOKEN: "fixture",
        CLOUDFLARE_API_TOKEN: "fixture",
        VERCEL_TOKEN: "fixture",
      },
    },
  );
  const [prepared, invocation] = output.trim().split("\n").map(JSON.parse);
  t.after(() => rmSync(prepared.directory, { recursive: true, force: true }));
  const option = (name) => invocation.args[invocation.args.indexOf(name) + 1];
  assert.equal(invocation.args[1], "deepsec@2.3.10");
  assert.equal(option("--model"), "gpt-6-astra");
  assert.equal(option("--agent"), "codex");
  assert.equal(option("--model-auth"), "local");
  assert.equal(option("--concurrency"), "1");
  assert.equal(option("--max-duration"), "10m");
  assert.equal(realpathSync(invocation.cwd), realpathSync(prepared.target));
  assert.deepEqual(invocation.productionKeys, []);
  assert.equal(invocation.networkControl, "1");
});
