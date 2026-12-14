import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { openStore } from "../../server/store.ts";

test("CLI imports a source directory and historical manifest, publishes once and retains versions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "maria-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inbox = join(root, "inbox");
  await mkdir(inbox);
  await writeFile(join(inbox, "suivi.md"), "# Suivi\nPremière observation.");
  const env = { ...process.env, DATA_DIR: join(root, "data") };
  const run = (script, ...args) =>
    execFileSync(process.execPath, [resolve("scripts", script), ...args], {
      env,
      encoding: "utf8",
    });
  assert.equal(JSON.parse(run("import.ts", inbox)).added, 1);
  assert.match(stripVTControlCharacters(run("publish.ts")), /count: 1/);
  const manifest = join(root, "history.json");
  await writeFile(
    manifest,
    JSON.stringify({
      schemaVersion: 1,
      documents: [
        {
          sourceKey: "suivi.md",
          filename: "suivi.md",
          sourceRevision: "second",
          content: "# Suivi\nCorrection sourcée.",
        },
      ],
    }),
  );
  assert.equal(JSON.parse(run("import.ts", manifest)).updated, 1);
  assert.equal(JSON.parse(run("import.ts", manifest)).unchanged, 1);
  run("publish.ts");
  assert.match(run("publish.ts"), /Aucune modification/);
  const store = openStore(join(env.DATA_DIR, "maria.sqlite"));
  try {
    const doc = store.document(store.list()[0].id);
    assert.equal(doc.versions.length, 2);
    assert.match(doc.body, /Correction sourcée/);
  } finally {
    store.close();
  }
});

test("cloud key preparation is private, repeatable and never prints secrets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "maria-keys-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = () =>
    execFileSync(
      process.execPath,
      [resolve("scripts/prepare-cloud-secrets.ts")],
      { cwd: root, encoding: "utf8" },
    );
  const output = run();
  const path = join(root, ".local/cloudflare-secrets.json");
  const before = await readFile(path, "utf8");
  const keys = JSON.parse(before);
  assert.notEqual(keys.MARIA_ADMIN_TOKEN, keys.MARIA_VIEWER_TOKEN);
  for (const key of Object.values(keys)) {
    assert.equal(key.length, 64);
    assert.ok(!output.includes(key));
  }
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  run();
  assert.equal(await readFile(path, "utf8"), before);
});
