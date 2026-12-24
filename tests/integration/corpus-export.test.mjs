import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";

const script = resolve("scripts/corpus-export.py");
const folderId = "a".repeat(32);
const folderPath = "/Corpus fictif";

function inventoryFile(path, id, bytes) {
  return {
    relative_path: path,
    kind: "file",
    classification: "ordinary_library_file",
    library_path: `${folderPath}/${path}`,
    size_bytes: bytes,
    library_file_id: `libfile_${id}`,
    file_id: `transport_${id}`,
    version_id: "1",
    modified_at: "2026-01-01T00:00:00Z",
    mime_type: "text/plain",
  };
}

async function fixture(t, name, content, declaredBytes = content.length) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `cahier-corpus-export-${name}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const mirror = join(root, "mirror");
  const output = join(root, "export");
  const sourcePath = "sources/document.txt";
  await mkdir(join(mirror, "sources"), { recursive: true });
  await writeFile(join(mirror, sourcePath), content);
  const inventory = join(root, "inventory.json");
  await writeFile(
    inventory,
    JSON.stringify({
      root: {
        verified: true,
        native_metadata: { id: folderId, path: folderPath },
      },
      traversal: { complete: true },
      errors: [],
      files: [inventoryFile(sourcePath, "fixture", declaredBytes)],
    }),
  );
  return { root, mirror, output, sourcePath, inventory };
}

function exportArgs({ inventory, output, mirror }) {
  return [script, inventory, output, "--files", mirror, "--after", inventory];
}

function exportEnv() {
  return {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    CAHIER_CORPUS_FOLDER_ID: folderId,
    CAHIER_CORPUS_FOLDER_PATH: folderPath,
  };
}

test("corpus export archives the opened mirror file when its path is replaced", async (t) => {
  const trusted = Buffer.from("trusted corpus bytes");
  const secret = Buffer.from("outside secret bytes");
  assert.equal(trusted.length, secret.length);
  const setup = await fixture(t, "race", trusted);
  const secretPath = join(setup.root, "secret.txt");
  await writeFile(secretPath, secret);
  const harness = String.raw`
import importlib.util, json, os, sys, zipfile
script, inventory, output, mirror, secret = sys.argv[1:]
spec = importlib.util.spec_from_file_location("corpus_export", script)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
open_regular = module.open_regular_beneath
def replace_after_open(base_fd, relative):
    source, metadata = open_regular(base_fd, relative)
    current = os.path.join(mirror, *relative.split("/"))
    os.replace(current, current + ".opened")
    os.symlink(secret, current)
    return source, metadata
module.open_regular_beneath = replace_after_open
sys.argv = [script, inventory, output, "--files", mirror, "--after", inventory]
module.main()
with open(os.path.join(output, "transfer.json")) as stream:
    transfer = json.load(stream)
with zipfile.ZipFile(transfer["packs"][0]["path"]) as archive:
    data = archive.read("files/libfile_fixture")
    manifest = json.loads(archive.read("manifest.json"))
print(json.dumps({"data": data.decode(), "manifest": manifest}))
`;
  const result = spawnSync(
    "python3",
    [
      "-c",
      harness,
      script,
      setup.inventory,
      setup.output,
      setup.mirror,
      secretPath,
    ],
    { encoding: "utf8", env: exportEnv() },
  );
  assert.equal(result.status, 0, result.stderr);
  const exported = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(exported.data, trusted.toString());
  assert.equal(
    exported.manifest.files[0].sha256,
    createHash("sha256").update(trusted).digest("hex"),
  );
});

test("corpus export rejects parent-directory symlinks beneath the mirror", async (t) => {
  const setup = await fixture(t, "directory-link", Buffer.from("fixture"));
  const outside = join(setup.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "document.txt"), "fixture");
  await rm(join(setup.mirror, "sources"), { recursive: true });
  await symlink(outside, join(setup.mirror, "sources"));
  const result = spawnSync("python3", exportArgs(setup), {
    encoding: "utf8",
    env: exportEnv(),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SOURCE_PATH_NOT_CONFINED/);
  assert.deepEqual(await readdir(setup.output), []);
});

test("corpus export opens the leaf without blocking before checking its type", async (t) => {
  const setup = await fixture(t, "nonblocking", Buffer.from("fixture"));
  const harness = String.raw`
import importlib.util, os, stat, sys
from types import SimpleNamespace
from unittest.mock import patch

script, mirror, relative = sys.argv[1:]
spec = importlib.util.spec_from_file_location("corpus_export", script)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
base_fd = os.open(mirror, os.O_RDONLY | os.O_DIRECTORY)
try:
    with patch.object(os, "open", wraps=os.open) as open_file, patch.object(
        os, "fstat", return_value=SimpleNamespace(st_mode=stat.S_IFIFO)
    ):
        try:
            module.open_regular_beneath(base_fd, relative)
        except ValueError as error:
            assert str(error) == "SOURCE_FILE_NOT_REGULAR"
        else:
            raise AssertionError("Expected rejection for non-regular file metadata")
        assert open_file.call_args.args[1] & os.O_NONBLOCK
finally:
    os.close(base_fd)
`;
  const result = spawnSync(
    "python3",
    ["-c", harness, script, setup.mirror, setup.sourcePath],
    { encoding: "utf8", env: exportEnv() },
  );
  assert.equal(result.status, 0, result.stderr);
});

test("corpus export keeps validation active under Python optimization", async (t) => {
  const setup = await fixture(t, "optimized", Buffer.from("too long"), 3);
  const result = spawnSync("python3", ["-O", ...exportArgs(setup)], {
    encoding: "utf8",
    env: exportEnv(),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FILE_SIZE_MISMATCH/);
  assert.deepEqual(await readdir(setup.output), []);
});

test("corpus export stages large originals outside the mutable mirror", async (t) => {
  const content = Buffer.alloc(7 * 1024 * 1024 + 1, 0x61);
  const setup = await fixture(t, "single", content);
  const result = spawnSync("python3", exportArgs(setup), {
    encoding: "utf8",
    env: exportEnv(),
  });
  assert.equal(result.status, 0, result.stderr);
  const transfer = JSON.parse(
    await readFile(join(setup.output, "transfer.json"), "utf8"),
  );
  assert.equal(transfer.packs.length, 0);
  assert.equal(transfer.singleFiles.length, 1);
  const [single] = transfer.singleFiles;
  assert.ok(!relative(setup.output, single.localPath).startsWith(".."));
  assert.ok(relative(setup.mirror, single.localPath).startsWith(".."));
  assert.deepEqual(await readFile(single.localPath), content);
  assert.equal(
    single.sha256,
    createHash("sha256").update(content).digest("hex"),
  );
});

test("corpus re-export preserves completed transfers until a new export succeeds", async (t) => {
  const setup = await fixture(t, "retry", Buffer.from("first version"));
  const updatedContent = Buffer.from("other version");
  const largeContent = Buffer.alloc(7 * 1024 * 1024 + 1, 0x61);
  const largePath = "large.txt";
  const largeSource = join(setup.mirror, largePath);
  const inventory = JSON.parse(await readFile(setup.inventory, "utf8"));
  inventory.files.push(inventoryFile(largePath, "large", largeContent.length));
  await writeFile(setup.inventory, JSON.stringify(inventory));
  await writeFile(largeSource, largeContent);
  const run = () =>
    spawnSync("python3", exportArgs(setup), {
      encoding: "utf8",
      env: exportEnv(),
    });
  const transferPath = join(setup.output, "transfer.json");
  const manifestPath = join(setup.output, "manifest.json");

  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const firstTransfer = await readFile(transferPath, "utf8");
  const firstManifest = await readFile(manifestPath, "utf8");
  const initialEntries = (await readdir(setup.output)).sort();
  const {
    packs: [firstPack],
    singleFiles: [firstSingle],
  } = JSON.parse(firstTransfer);

  inventory.files[0].version_id = "2";
  await writeFile(setup.inventory, JSON.stringify(inventory));
  await writeFile(join(setup.mirror, setup.sourcePath), updatedContent);
  await rm(largeSource);
  const failed = run();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /SOURCE_PATH_NOT_CONFINED/);
  assert.equal(await readFile(transferPath, "utf8"), firstTransfer);
  assert.equal(await readFile(manifestPath, "utf8"), firstManifest);
  assert.deepEqual((await readdir(setup.output)).sort(), initialEntries);
  assert.equal(
    createHash("sha256")
      .update(await readFile(firstPack.path))
      .digest("hex"),
    firstPack.sha256,
  );

  await writeFile(largeSource, largeContent);
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  const nextManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(nextManifest.files[0].revision, "2");
  const {
    packs: [nextPack],
    singleFiles: [nextSingle],
  } = JSON.parse(await readFile(transferPath, "utf8"));
  assert.notEqual(nextPack.path, firstPack.path);
  assert.notEqual(nextSingle.localPath, firstSingle.localPath);
  assert.notEqual(nextPack.sha256, firstPack.sha256);
  assert.equal(
    createHash("sha256")
      .update(await readFile(nextPack.path))
      .digest("hex"),
    nextPack.sha256,
  );
  assert.equal(
    createHash("sha256")
      .update(await readFile(firstPack.path))
      .digest("hex"),
    firstPack.sha256,
  );
  assert.deepEqual(await readFile(firstSingle.localPath), largeContent);
  assert.deepEqual(await readFile(nextSingle.localPath), largeContent);
});
