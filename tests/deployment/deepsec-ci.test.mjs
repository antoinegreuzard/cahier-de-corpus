import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  changedSources,
  staticReport,
  summary,
} from "../../scripts/deepsec-ci.mjs";

test("Deepsec CI scopes to the PR merge base, excludes deletions, private files and symlinks, and never executes project configuration", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "cahier-ci-diff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  git("init", "-b", "main");
  mkdirSync(path.join(root, "server"));
  mkdirSync(path.join(root, "corpus"));
  writeFileSync(path.join(root, "server/a.ts"), "export const version=1;");
  writeFileSync(path.join(root, "server/deleted.ts"), "old");
  git("add", ".");
  git("commit", "-m", "baseline");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-b", "feature");
  writeFileSync(path.join(root, "server/a.ts"), "export const version=2;");
  writeFileSync(path.join(root, ".env"), "FAKE_PRIVATE_VALUE");
  writeFileSync(path.join(root, "corpus/source.md"), "FAKE_CORPUS_VALUE");
  writeFileSync(path.join(root, "server/.secret.ts"), "FAKE_SECRET");
  symlinkSync(path.join(root, ".env"), path.join(root, "server/link.ts"));
  writeFileSync(
    path.join(root, "deepsec.config.ts"),
    'throw Error("Never execute PR config");',
  );
  rmSync(path.join(root, "server/deleted.ts"));
  git("add", ".");
  git("commit", "-m", "feature");
  const head = git("rev-parse", "HEAD");
  git("checkout", "main");
  writeFileSync(path.join(root, "server/base-only.ts"), "base only");
  git("add", ".");
  git("commit", "-m", "main moved");
  const newBase = git("rev-parse", "HEAD");
  git("checkout", "feature");
  const result = changedSources(root, newBase, head);
  t.after(() => rmSync(result.directory, { recursive: true, force: true }));
  assert.equal(result.files, 1);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(result.directory, "sources.json"))).files,
    ["server/a.ts"],
  );
  assert.equal(
    readFileSync(path.join(result.target, "server/a.ts"), "utf8"),
    "export const version=2;",
  );
  assert.throws(
    () => changedSources(root, "--output=/tmp/invalid", head),
    /empreintes/,
  );
  assert.throws(
    () => changedSources(root, base + "; false", head),
    /empreintes/,
  );
  assert.throws(() => changedSources(root, "0".repeat(40), head), /Diff Git/);
});

test("Deepsec static reports expose candidate locations and explicitly distinguish them from an AI verdict", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "cahier-ci-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(staticReport(root), []);
  const dir = path.join(root, "data/cahier-de-corpus/files/server");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "a.ts.json"),
    JSON.stringify({
      filePath: "server/a.ts",
      candidates: [
        {
          vulnSlug: "missing-auth",
          lineNumbers: [12],
          snippet: "untrusted raw code",
        },
      ],
      findings: [],
    }),
  );
  const files = staticReport(root);
  assert.deepEqual(files, [
    {
      path: "server/a.ts",
      candidates: [{ matcher: "missing-auth", lines: [12] }],
    },
  ]);
  const text = summary({ sourceFiles: 1, files });
  assert.match(text, /1 correspondances candidates/);
  assert.match(text, /pas des vulnérabilités confirmées/);
  assert.match(text, /Aucune IA, clé API/);
  assert.ok(!text.includes("untrusted raw code"));
});
