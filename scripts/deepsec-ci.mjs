import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditProjectId,
  prepareAudit,
  subscriptionEnvironment,
} from "./prepare-security-audit.mjs";

const version = "2.3.10";
export function changedSources(root, base, head) {
  if (![base, head].every((sha) => /^[a-f0-9]{40,64}$/.test(sha || "")))
    throw new Error("Deux empreintes de commit complètes sont requises.");
  const result = spawnSync(
    "git",
    [
      "diff",
      "--name-only",
      "--diff-filter=ACMRT",
      "-z",
      `${base}...${head}`,
      "--",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error("Diff Git indisponible.");
  return prepareAudit(root, result.stdout.split("\0"));
}
export function staticReport(directory) {
  const files = path.join(directory, "data", auditProjectId, "files");
  if (!existsSync(files)) return [];
  return readdirSync(files, { recursive: true })
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = JSON.parse(readFileSync(path.join(files, name), "utf8"));
      return {
        path: file.filePath,
        candidates: file.candidates.map(({ vulnSlug, lineNumbers }) => ({
          matcher: vulnSlug,
          lines: lineNumbers,
        })),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
export function summary(report) {
  const candidates = report.files.reduce(
    (n, file) => n + file.candidates.length,
    0,
  );
  return `# Deepsec — scan statique des changements\n\n${report.sourceFiles} fichiers sources copiés ; ${candidates} correspondances candidates dans ${report.files.length} fichiers.\n\nVersion : ${version}. Aucune IA, clé API ou connexion ChatGPT utilisée par ce job.\n\nLes correspondances sont des pistes à examiner, pas des vulnérabilités confirmées. Ce job échoue sur une erreur d’exécution ; il ne rend pas de verdict de sécurité IA. Les tests de non-régression de la CI restent bloquants.\n\nLe rapport JSON contient les chemins, motifs et lignes à examiner. La revue IA locale utilise npm run audit:deepsec, avec la session ChatGPT de l’opérateur.\n`;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = process.cwd();
  const base = process.env.DEEPSEC_BASE_SHA;
  const head = process.env.DEEPSEC_HEAD_SHA;
  const env = Object.fromEntries(
    Object.entries(subscriptionEnvironment(process.env)).filter(
      ([key]) =>
        !/TOKEN|SECRET|PASSWORD|API_KEY|^(E2E_|OAUTH_|GITHUB_|GOOGLE_)|^(NODE_OPTIONS|DATA_DIR|LIBRARY_DIR)$/.test(
          key,
        ),
    ),
  );
  const prepared = changedSources(root, base, head);
  const output = path.join(root, ".local/deepsec-ci");
  mkdirSync(output, { recursive: true });
  const report = {
    mode: "static-candidates",
    deepsecVersion: version,
    base,
    head,
    sourceFiles: prepared.files,
    files: [],
  };
  if (prepared.files) {
    const workspace = mkdtempSync(path.join(tmpdir(), "cahier-deepsec-ci-"));
    writeFileSync(
      path.join(workspace, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        dependencies: { deepsec: version },
      }),
    );
    writeFileSync(
      path.join(workspace, "deepsec.config.ts"),
      `import {defineConfig} from 'deepsec/config';\nexport default defineConfig({ai:{mode:'local',provider:'local'},projects:[{id:${JSON.stringify(auditProjectId)},root:${JSON.stringify(prepared.target)}}]});\n`,
    );
    const install = spawnSync(
      "npm",
      ["install", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: workspace, env, stdio: "inherit", timeout: 300000 },
    );
    if (install.status !== 0)
      throw new Error("Installation de Deepsec impossible.");
    const scan = spawnSync(
      process.execPath,
      [
        "node_modules/deepsec/dist/cli.mjs",
        "scan",
        "--project-id",
        auditProjectId,
      ],
      { cwd: workspace, env, stdio: "inherit", timeout: 180000 },
    );
    if (scan.status !== 0) throw new Error("Scan statique Deepsec en échec.");
    report.files = staticReport(workspace);
  }
  writeFileSync(
    path.join(output, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  const markdown = summary(report);
  writeFileSync(path.join(output, "summary.md"), markdown);
  console.log(markdown);
}
