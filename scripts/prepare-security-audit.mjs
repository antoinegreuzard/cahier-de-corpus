import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const auditProjectId = "cahier-de-corpus";

const rootFiles = new Set([
  "package.json",
  "package-lock.json",
  "scripts/eslint/package.json",
  "next.config.ts",
  "proxy.ts",
  "wrangler.jsonc",
  "tsconfig.json",
  "tsconfig.server.json",
  "tsconfig.worker.json",
]);
export function auditSource(name) {
  // Workflow definitions contain executable CI policy, not credential values.
  if (/^\.github\/workflows\/[a-zA-Z0-9_-]+\.ya?ml$/.test(name)) return true;
  if (
    !name ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.split("/").includes("node_modules") ||
    name.split("/").some((part) => part === ".." || part.startsWith("."))
  )
    return false;
  return (
    rootFiles.has(name) ||
    /^(app|lib|src|server|shared|worker|scripts|tests)\/.*\.(?:[cm]?js|tsx?|scss|css)$/.test(
      name,
    )
  );
}
export function subscriptionEnvironment(environment) {
  for (const key of [
    "OPENAI_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "AI_GATEWAY_API_KEY",
  ])
    if (environment[key])
      throw new Error(
        "Une clé API de modèle est présente. L’audit exige une session Codex/ChatGPT sans clé API.",
      );
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key]) =>
        !/TOKEN|SECRET|PASSWORD|API_KEY|^(CAHIER_|CORPUS_|CAHIER_|CLOUDFLARE_|VERCEL(?:_|$)|E2E_|OAUTH_|GITHUB_|GOOGLE_)|^(DATA_DIR|LIBRARY_DIR)$/.test(
          key,
        ),
    ),
  );
}
export function prepareAudit(root, files) {
  const directory = mkdtempSync(path.join(tmpdir(), "cahier-security-"));
  const target = path.join(directory, "source");
  const base = realpathSync(root);
  const copied = [];
  for (const name of files.filter(auditSource)) {
    const source = path.join(root, name);
    if (
      !lstatSync(source, { throwIfNoEntry: false })?.isFile() ||
      !realpathSync(source).startsWith(base + path.sep)
    )
      continue;
    const destination = path.join(target, name);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    copied.push(name);
  }
  writeFileSync(
    path.join(directory, "sources.json"),
    JSON.stringify({ files: copied.sort() }, null, 2) + "\n",
  );
  return { directory, target, files: copied.length };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const run = process.argv.includes("--run");
  if (process.argv.slice(2).some((arg) => arg !== "--run"))
    throw new Error("Seule l’option --run est acceptée.");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  });
  if (files.status !== 0) throw new Error("Inventaire Git indisponible.");
  const env = subscriptionEnvironment(process.env);
  if (run) {
    const login = spawnSync("codex", ["login", "status"], {
      env,
      encoding: "utf8",
    });
    if (login.status !== 0 || !/chatgpt/i.test(login.stdout + login.stderr))
      throw new Error(
        "Connectez le CLI Codex avec ChatGPT avant cet audit. Aucune connexion API n’est utilisée en remplacement.",
      );
  }
  const prepared = prepareAudit(root, files.stdout.split("\0"));
  console.log(JSON.stringify(prepared));
  const args = [
    "--yes",
    "deepsec@2.3.10",
    "init",
    ".deepsec",
    ".",
    "--id",
    auditProjectId,
    "--agent",
    "codex",
    "--model-auth",
    "local",
    "--model",
    "gpt-6-astra",
    "--package-manager",
    "npm",
    "--concurrency",
    "1",
    "--max-duration",
    "10m",
    "--yes",
    "--output",
    "jsonl",
  ];
  if (run) {
    const result = spawnSync("npx", args, {
      cwd: prepared.target,
      env,
      stdio: "inherit",
      timeout: 600000,
    });
    process.exitCode = result.status ?? 1;
  } else
    console.log(
      "Préparation seule. Pour lancer l’audit avec la session ChatGPT : npm run audit:deepsec",
    );
}
