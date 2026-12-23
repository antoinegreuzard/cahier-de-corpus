import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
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

async function fixture(t, name, content, declaredBytes = content.length) {
  const root = await mkdtemp(join(tmpdir(), `cahier-corpus-export-${name}-`));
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
      files: [
        {
          relative_path: sourcePath,
          kind: "file",
          classification: "ordinary_library_file",
          library_path: `${folderPath}/${sourcePath}`,
          size_bytes: declaredBytes,
          library_file_id: "libfile_fixture",
          file_id: "transport_fixture",
          version_id: "1",
          modified_at: "2026-01-01T00:00:00Z",
          mime_type: "text/plain",
        },
      ],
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
with zipfile.ZipFile(os.path.join(output, "pack-0000.zip")) as archive:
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
  await assert.rejects(access(join(setup.output, "pack-0000.zip")));
});

test("corpus export keeps validation active under Python optimization", async (t) => {
  const setup = await fixture(t, "optimized", Buffer.from("too long"), 3);
  const result = spawnSync("python3", ["-O", ...exportArgs(setup)], {
    encoding: "utf8",
    env: exportEnv(),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /FILE_SIZE_MISMATCH/);
  await assert.rejects(access(join(setup.output, "pack-0000.zip")));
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
