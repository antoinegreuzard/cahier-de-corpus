import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(path.join(root, file), "utf8");
const coverage = JSON.parse(read("specs/coverage.json"));
function files(directory) {
  return readdirSync(path.join(root, directory), {
    withFileTypes: true,
  }).flatMap((entry) =>
    entry.isDirectory()
      ? files(`${directory}/${entry.name}`)
      : [`${directory}/${entry.name}`],
  );
}

test("chaque domaine possède des artefacts et une traçabilité complète FR → AC → US → tâche → preuve", () => {
  const actual = readdirSync(path.join(root, "specs"), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `specs/${e.name}`)
    .sort();
  assert.deepEqual(coverage.features.map((f) => f.directory).sort(), actual);
  for (const feature of coverage.features) {
    const { directory } = feature;
    for (const name of [
      "spec.md",
      "plan.md",
      "tasks.md",
      "research.md",
      "data-model.md",
      "quickstart.md",
      "contracts/interface.md",
      "validation.md",
      "checklists/requirements.md",
    ]) {
      assert.ok(read(`${directory}/${name}`).trim(), `${directory}/${name}`);
    }
    const spec = read(`${directory}/spec.md`);
    const tasks = read(`${directory}/tasks.md`);
    const validation = read(`${directory}/validation.md`);
    const ids = [...spec.matchAll(/^- \*\*(FR-\d+)\*\*/gm)].map((m) => m[1]);
    assert.ok(ids.length > 0, directory);
    assert.equal(new Set(ids).size, ids.length, directory);
    assert.deepEqual(
      feature.requirements.map((r) => r.id).sort(),
      ids.sort(),
      directory,
    );
    for (const requirement of feature.requirements) {
      assert.ok(
        spec.includes(`### ${requirement.story} —`),
        `${directory}: ${requirement.story}`,
      );
      assert.ok(
        spec.includes(`**${requirement.acceptance} · ${requirement.id}**`),
        `${directory}: ${requirement.id}`,
      );
      const task = tasks
        .split("\n")
        .find(
          (line) =>
            line.startsWith(`- [x] ${requirement.task} `) ||
            line.startsWith(`- [ ] ${requirement.task} `),
        );
      assert.ok(
        task?.includes(requirement.id) &&
          task.includes(`[${requirement.story}]`),
        `${directory}: tâche ${requirement.task}/${requirement.id}`,
      );
      assert.ok(
        validation.includes(`${requirement.id} / ${requirement.acceptance}`),
      );
      assert.ok(
        requirement.tests.length || requirement.manual,
        `${directory}: preuve absente ${requirement.id}`,
      );
      for (const file of requirement.tests) {
        assert.match(file, /^tests\/.+\.(test|spec)\.mjs$/);
        assert.ok(
          read(file).includes("test("),
          `${directory}: test inexistant ${file}`,
        );
      }
      if (requirement.manual)
        assert.ok(
          validation.includes(requirement.manual),
          `${directory}: procédure absente`,
        );
    }
    for (const source of feature.sources)
      assert.ok(existsSync(path.join(root, source)), source);
  }
});

test("les routes de l’application et les liens locaux des dossiers Spec Kit sont référencés", () => {
  const routes = files("app")
    .filter((file) => /\/(page|layout|not-found)\.tsx$/.test(file))
    .sort();
  assert.deepEqual(Object.keys(coverage.routes).sort(), routes);
  const domains = new Set(coverage.features.map((f) => f.directory));
  for (const domain of Object.values(coverage.routes))
    assert.ok(domains.has(domain), domain);
  for (const file of files("specs").filter((file) => file.endsWith(".md"))) {
    for (const [, link] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:|^#/i.test(link)) continue;
      assert.ok(
        existsSync(path.resolve(root, path.dirname(file), link.split("#")[0])),
        `${file}: ${link}`,
      );
    }
  }
});

test("les prérequis analyse/implémentation Spec Kit reconnaissent chaque domaine sans changer la sélection", () => {
  const pointer = path.join(root, ".specify/feature.json");
  const before = existsSync(pointer) ? readFileSync(pointer, "utf8") : null;
  for (const feature of coverage.features) {
    const result = spawnSync(
      "bash",
      [
        ".specify/scripts/bash/check-prerequisites.sh",
        "--json",
        "--require-spec",
        "--require-tasks",
        "--include-tasks",
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          SPECIFY_FEATURE_DIRECTORY: path.join(root, feature.directory),
          SPECIFY_FEATURE_NO_PERSIST: "1",
        },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.FEATURE_DIR, path.join(root, feature.directory));
    assert.ok(data.AVAILABLE_DOCS.includes("tasks.md"));
  }
  assert.equal(
    existsSync(pointer) ? readFileSync(pointer, "utf8") : null,
    before,
  );
});
