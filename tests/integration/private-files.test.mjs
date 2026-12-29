import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { openStore } from "../../server/store.ts";

const cwd = new URL("../..", import.meta.url);
// The usual defaults: files readable by every account of the machine.
const usual = (command) => ["-c", `umask 022; exec ${command}`];
const node = JSON.stringify(process.execPath);

async function openDirectory(t) {
  const root = await mkdtemp(join(tmpdir(), "cahier-private-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const shared = join(root, "partage");
  await mkdir(shared);
  await chmod(shared, 0o755);
  return { root, shared };
}

async function assertPrivate(directory) {
  const names = await readdir(directory);
  for (const name of names) {
    const { mode } = await stat(join(directory, name));
    assert.equal(mode & 0o077, 0, `${name} ${(mode & 0o777).toString(8)}`);
  }
  return names;
}

test("a historic backup stays private in a directory open to other accounts", async (t) => {
  const { root, shared } = await openDirectory(t);
  const dataDir = join(root, "donnees");
  const store = openStore(join(dataDir, "archive.sqlite"));
  store.close();
  execFileSync(
    "/bin/sh",
    usual(`${node} scripts/backup.ts ${JSON.stringify(shared)}`),
    { cwd, env: { ...process.env, DATA_DIR: dataDir } },
  );
  const names = await assertPrivate(shared);
  assert.equal(names.length, 1);
  assert.match(names[0], /\.sqlite$/);
});

test("a manual import creates a private database", async (t) => {
  const { root, shared } = await openDirectory(t);
  const source = join(root, "notes.json");
  const note = { sourceKey: "note.md", filename: "note.md", content: "# Note" };
  await writeFile(source, JSON.stringify({ documents: [note] }));
  execFileSync(
    "/bin/sh",
    usual(`${node} scripts/import.ts ${JSON.stringify(source)}`),
    { cwd, env: { ...process.env, DATA_DIR: shared }, stdio: "ignore" },
  );
  assert.deepEqual(await assertPrivate(shared), ["archive.sqlite"]);
});

test("open databases keep their journal private", async (t) => {
  const { shared } = await openDirectory(t);
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  const store = openStore(join(shared, "archive.sqlite"));
  const portable = openLocalSqlite(join(shared, "cahier.sqlite"));
  t.after(() => Promise.all([store.close(), portable.close()]));
  await portable.execute("CREATE TABLE note (id INTEGER)");
  const names = await assertPrivate(shared);
  for (const name of ["archive.sqlite-wal", "cahier.sqlite-wal"])
    assert.ok(names.includes(name), name);
});

test("the Node server creates private files in a directory open to other accounts", async (t) => {
  const { shared } = await openDirectory(t);
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  const server = spawn("/bin/sh", usual(`${node} server/index.ts`), {
    cwd,
    env: { PATH: process.env.PATH, DATA_DIR: shared, PORT: String(port) },
    stdio: "ignore",
  });
  const closed = once(server, "exit");
  t.after(async () => {
    server.kill();
    await closed;
  });
  let healthy = false;
  for (let attempt = 0; attempt < 100 && !healthy; attempt++) {
    healthy = await fetch(`http://127.0.0.1:${port}/api/health`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (!healthy) await delay(100);
  }
  assert.ok(healthy);
  const names = await assertPrivate(shared);
  assert.ok(names.some((name) => name.endsWith(".sqlite")));
});
