import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), "cahier spec-kit-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, ".specify"), path.join(directory, ".specify"), {
    recursive: true,
    filter: (source) => path.basename(source) !== "feature.json",
  });
  const env = { ...process.env, SPECIFY_INIT_DIR: directory };
  for (const key of [
    "SPECIFY_FEATURE",
    "SPECIFY_FEATURE_DIRECTORY",
    "SPECIFY_FEATURE_NO_PERSIST",
  ])
    delete env[key];
  function run(script, args = [], success = true) {
    const result = spawnSync(
      "bash",
      [path.join(directory, ".specify/scripts/bash", script), ...args],
      {
        cwd: directory,
        env,
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.ifError(result.error);
    if (success) {
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }
    assert.notEqual(
      result.status,
      0,
      "Le contrôle doit refuser des prérequis incomplets",
    );
    return result.stderr;
  }
  return { directory, run };
}

test("Spec Kit : création, sélection persistante, plan et prérequis de tâches", (t) => {
  const { directory, run } = fixture(t);
  const created = run("create-new-feature.sh", [
    "--json",
    "--short-name",
    "essai",
    "Scénario fictif",
  ]);
  assert.equal(created.BRANCH_NAME, "001-essai");
  assert.ok(readFileSync(created.SPEC_FILE, "utf8").includes("User Scenarios"));
  assert.ok(existsSync(path.join(directory, ".specify/feature.json")));
  assert.match(
    run("check-prerequisites.sh", ["--json", "--require-spec"], false),
    /plan\.md/,
  );
  const plan = run("setup-plan.sh", ["--json"]);
  assert.equal(plan.FEATURE_SPEC, created.SPEC_FILE);
  assert.ok(
    readFileSync(plan.IMPL_PLAN, "utf8").includes("Constitution Check"),
  );
  const authored = "# Plan rédigé\n\nNe pas écraser.\n";
  writeFileSync(plan.IMPL_PLAN, authored);
  run("setup-plan.sh", ["--json"]);
  assert.equal(readFileSync(plan.IMPL_PLAN, "utf8"), authored);
  const tasks = run("setup-tasks.sh", ["--json"]);
  assert.ok(tasks.TASKS_TEMPLATE_CONTENT.includes("Phase 1"));
  assert.match(
    run("check-prerequisites.sh", ["--json", "--require-tasks"], false),
    /tasks\.md/,
  );
  writeFileSync(
    path.join(plan.FEATURE_DIR, "tasks.md"),
    "# Tâches fictives\n\n- [ ] T001 Vérifier le scénario fictif\n",
  );
  const ready = run("check-prerequisites.sh", [
    "--json",
    "--require-spec",
    "--require-tasks",
    "--include-tasks",
  ]);
  assert.equal(ready.FEATURE_DIR, plan.FEATURE_DIR);
  assert.ok(ready.AVAILABLE_DOCS.includes("tasks.md"));
  rmSync(created.SPEC_FILE);
  assert.match(
    run("check-prerequisites.sh", ["--json", "--require-spec"], false),
    /spec\.md/,
  );
});

test("Spec Kit : checklist disponible dès la spécification sans plan ni tâches", (t) => {
  const { directory, run } = fixture(t);
  const created = run("create-new-feature.sh", [
    "--json",
    "--short-name",
    "checklist",
    "Exigences fictives",
  ]);
  const pointer = path.join(directory, ".specify/feature.json");
  const before = readFileSync(pointer, "utf8");
  const paths = run("check-prerequisites.sh", ["--json", "--paths-only"]);
  assert.equal(paths.FEATURE_SPEC, created.SPEC_FILE);
  assert.ok(readFileSync(paths.FEATURE_SPEC, "utf8").trim());
  const template = run("resolve-template.sh", ["checklist-template", "--json"]);
  assert.equal(template.TEMPLATE_NAME, "checklist-template");
  assert.equal(
    template.TEMPLATE_CONTENT,
    readFileSync(
      path.join(directory, ".specify/templates/checklist-template.md"),
      "utf8",
    ),
  );
  assert.equal(existsSync(paths.IMPL_PLAN), false);
  assert.equal(existsSync(paths.TASKS), false);
  assert.equal(readFileSync(pointer, "utf8"), before);
  assert.match(
    run("check-prerequisites.sh", ["--json", "--require-tasks"], false),
    /plan\.md/,
  );
  rmSync(path.join(directory, ".specify/templates/checklist-template.md"));
  assert.match(
    run("resolve-template.sh", ["checklist-template", "--json"], false),
    /Could not resolve/,
  );
});

test("Spec Kit : références migrées, prochain numéro et simulation sans écriture", (t) => {
  const { directory, run } = fixture(t);
  cpSync(path.join(root, "specs"), path.join(directory, "specs"), {
    recursive: true,
  });
  const before = readdirSync(path.join(directory, "specs"));
  const dry = run("create-new-feature.sh", [
    "--dry-run",
    "--json",
    "--short-name",
    "essai",
    "Essai",
  ]);
  const highest = Math.max(
    ...before.map((name) => Number(name.match(/^(\d+)-/)?.[1] ?? 0)),
  );
  const number = (offset) => String(highest + offset).padStart(3, "0");
  assert.equal(dry.BRANCH_NAME, `${number(1)}-essai`);
  assert.equal(dry.DRY_RUN, true);
  assert.deepEqual(readdirSync(path.join(directory, "specs")), before);
  assert.equal(
    existsSync(path.join(directory, ".specify/feature.json")),
    false,
  );
  assert.equal(existsSync(dry.SPEC_FILE), false);
  const created = run("create-new-feature.sh", [
    "--json",
    "--short-name",
    "essai",
    "Essai",
  ]);
  assert.equal(created.BRANCH_NAME, dry.BRANCH_NAME);
  const next = run("create-new-feature.sh", [
    "--dry-run",
    "--json",
    "--short-name",
    "suivant",
    "Suivant",
  ]);
  assert.equal(next.BRANCH_NAME, `${number(2)}-suivant`);
});

test("Spec Kit : les liens locaux du catalogue et des références restent résolus", () => {
  const specs = path.join(root, "specs");
  const files = [
    path.join(root, "README.md"),
    path.join(root, "docs/spec-kit.md"),
    path.join(specs, "README.md"),
  ];
  for (const entry of readdirSync(specs, { withFileTypes: true })) {
    if (entry.isDirectory())
      files.push(path.join(specs, entry.name, "spec.md"));
  }
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:|^#/i.test(link)) continue;
      const destination = path.resolve(path.dirname(file), link.split("#")[0]);
      assert.ok(existsSync(destination), `${file}: lien cassé ${link}`);
    }
  }
});

test("Claude Code et Codex partagent les mêmes skills, sans copie", () => {
  const names = (directory) =>
    readdirSync(path.join(root, directory))
      .filter((name) => !name.startsWith("."))
      .sort();
  const skills = names(".agents/skills");
  assert.deepEqual(names(".claude/skills"), skills);
  for (const name of skills) {
    const source = path.join(root, ".agents/skills", name);
    assert.equal(
      realpathSync(path.join(root, ".claude/skills", name)),
      realpathSync(source),
      `${name}: lien vers .agents/skills attendu`,
    );
    assert.match(
      readFileSync(path.join(source, "SKILL.md"), "utf8"),
      new RegExp(`^---\\nname: "?${name}"?\\n`),
    );
  }
  // Ces fichiers remplaceraient AGENTS.md dans Claude Code.
  for (const file of ["CLAUDE.md", ".claude/CLAUDE.md"])
    assert.equal(existsSync(path.join(root, file)), false, file);
  // Next.js duplique ses blocs si un marqueur manque.
  const agents = readFileSync(path.join(root, "AGENTS.md"), "utf8");
  const markers = (kind) =>
    [...agents.matchAll(new RegExp(`<!-- ${kind}:(\\S+) -->`, "g"))].map(
      (match) => match[1],
    );
  assert.ok(markers("BEGIN").includes("nextjs-agent-upgrade"));
  assert.deepEqual(markers("BEGIN"), markers("END"));
});
