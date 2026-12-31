import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  stat,
  symlink,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { parseEnv, stripVTControlCharacters } from "node:util";
import { openStore } from "../../server/store.ts";

test("CLI imports documents and a historical manifest, publishes once and retains versions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inbox = join(
    root,
    process.platform === "linux" ? "inbox" : "inbox.zip",
  );
  const content = "# Suivi\nPremière observation.";
  if (process.platform === "linux") {
    await mkdir(inbox);
    await writeFile(join(inbox, "suivi.md"), content);
  } else {
    execFileSync("python3", [
      "-c",
      'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w"); z.writestr("suivi.md", sys.argv[2]); z.close()',
      inbox,
      content,
    ]);
  }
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
  const store = openStore(join(env.DATA_DIR, "archive.sqlite"));
  try {
    const doc = store.document(store.list()[0].id);
    assert.equal(doc.versions.length, 2);
    assert.match(doc.body, /Correction sourcée/);
  } finally {
    store.close();
  }
});

test("import, publication and the historical server never create a second database", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-portable-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = join(root, "lot.json");
  await writeFile(
    manifest,
    JSON.stringify({ documents: [{ sourceKey: "a.md", content: "# Lot" }] }),
  );
  const env = { ...process.env };
  for (const name of [
    "CAHIER_RUNTIME",
    "CAHIER_DATABASE_ENGINE",
    "CAHIER_ARCHIVE_DATABASE_FILE",
    "CORPUS_SOURCE",
  ])
    delete env[name];
  const refuse = async (dataDir, args, settings, message) => {
    const before = await readdir(dataDir);
    const { status, stderr } = spawnSync(process.execPath, args, {
      env: { ...env, DATA_DIR: dataDir, PORT: "0", ...settings },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(status, 1, args[0]);
    assert.match(stderr, message);
    assert.deepEqual(await readdir(dataDir), before);
  };
  const commands = [["scripts/import.ts", manifest], ["scripts/publish.ts"]];

  const fresh = join(root, "vide");
  await mkdir(fresh);
  for (const settings of [
    { CAHIER_RUNTIME: "portable" },
    { CAHIER_DATABASE_ENGINE: "postgres" },
  ])
    for (const command of commands)
      await refuse(fresh, command, settings, /réservée au profil historique/);

  // The settings can be missing from the terminal: the file is enough.
  const portable = join(root, "portable");
  await mkdir(portable);
  await writeFile(join(portable, "cahier.sqlite"), "");
  for (const command of commands)
    await refuse(portable, command, {}, /réservée au profil historique/);
  await refuse(portable, ["server/index.ts"], {}, /CAHIER_RUNTIME=portable/);

  // PostgreSQL and MariaDB leave only the originals in this directory.
  const external = join(root, "externe");
  await mkdir(join(external, "originaux/originals"), { recursive: true });
  for (const command of [...commands, ["server/index.ts"]])
    await refuse(external, command, {}, /profil portable/);

  // An archive can keep any name chosen by its installation.
  const other = join(root, "casse");
  for (const command of commands)
    assert.equal(
      spawnSync(process.execPath, command, {
        env: {
          ...env,
          DATA_DIR: other,
          CAHIER_ARCHIVE_DATABASE_FILE: "Cahier.sqlite",
        },
      }).status,
      0,
      command[0],
    );
  const renamed = { CAHIER_ARCHIVE_DATABASE_FILE: "cahier.sqlite" };
  const { status, stdout } = spawnSync(process.execPath, commands[0], {
    env: { ...env, DATA_DIR: fresh, ...renamed },
    encoding: "utf8",
  });
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).added, 1);
  // The same file through a link is not a second database.
  await symlink(fresh, join(root, "lien"));
  const linked = {
    CAHIER_ARCHIVE_DATABASE_FILE: join(root, "lien/cahier.sqlite"),
  };
  for (const args of [commands[1], ["scripts/backup.ts", join(root, "copie")]])
    assert.equal(
      spawnSync(process.execPath, args, {
        env: { ...env, DATA_DIR: fresh, ...linked },
      }).status,
      0,
      args[0],
    );
});

test("installation migration retains private settings and reopens the existing archive", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-migrate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "ancienne.sqlite");
  const store = openStore(path);
  store.import([{ sourceKey: "piece.md", content: "# Document conservé" }]);
  store.close();
  const input = join(root, ".env.before");
  const output = join(root, ".env.after");
  const secret = "x".repeat(40);
  const original = `DATA_DIR="${root}"\nANCIEN_ADMIN_TOKEN=${secret}\nNEXT_PUBLIC_ANCIEN_NAME="Équipe de lecture"\n`;
  await writeFile(input, original);
  const result = execFileSync(
    process.execPath,
    [
      resolve("scripts/migrate-installation.ts"),
      "--input",
      input,
      "--output",
      output,
      "--previous-prefix",
      "ANCIEN",
      "--previous-namespace",
      "ancien",
      "--archive-file",
      "ancienne.sqlite",
      "--archive-object",
      "instance-existing",
      "--data-volume",
      "volume-existing",
    ],
    { encoding: "utf8" },
  );
  assert.ok(!result.includes(secret));
  assert.equal(await readFile(input, "utf8"), original);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  const migrated = parseEnv(await readFile(output, "utf8"));
  assert.deepEqual(
    { ...migrated },
    {
      DATA_DIR: root,
      CAHIER_ADMIN_TOKEN: secret,
      NEXT_PUBLIC_CAHIER_NAME: "Équipe de lecture",
      CAHIER_PREVIOUS_NAMESPACE: "ancien",
      CAHIER_ARCHIVE_DATABASE_FILE: "ancienne.sqlite",
      CAHIER_ARCHIVE_OBJECT_NAME: "instance-existing",
      CAHIER_DATA_VOLUME: "volume-existing",
      CAHIER_DATA_VOLUME_EXTERNAL: "true",
    },
  );
  assert.match(
    stripVTControlCharacters(
      execFileSync(process.execPath, [resolve("scripts/publish.ts")], {
        env: { ...process.env, ...migrated },
        encoding: "utf8",
      }),
    ),
    /count: 1/,
  );
  const reopened = openStore(path);
  try {
    assert.equal(reopened.list()[0].title, "Document conservé");
  } finally {
    reopened.close();
  }
});

test("cloud key preparation is private, repeatable and never prints secrets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cahier-keys-"));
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
  assert.notEqual(keys.CAHIER_ADMIN_TOKEN, keys.CAHIER_VIEWER_TOKEN);
  for (const key of Object.values(keys)) {
    assert.equal(key.length, 64);
    assert.ok(!output.includes(key));
  }
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  run();
  assert.equal(await readFile(path, "utf8"), before);
});
