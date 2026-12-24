import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readDirectory, readZip } from "../server/importer.ts";
import { FILE_IMPORT_ORIGIN } from "../shared/branding.ts";

test(
  "directory imports preserve relative names, binary originals and skip hidden files",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "cahier-import-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "suivi.md"), "# Suivi");
    await writeFile(
      join(root, "sources", "plan.pdf"),
      Buffer.from([0, 1, 2, 255]),
    );
    await writeFile(join(root, ".private"), "ignored");
    const records = await readDirectory(root);
    assert.equal(records.length, 2);
    assert(records.every(({ origin }) => origin === FILE_IMPORT_ORIGIN));
    assert.equal(
      records.find((r) => r.sourceKey === "suivi.md").category,
      "travaux",
    );
    assert.deepEqual(
      Buffer.from(
        records.find((r) => r.sourceKey === "sources/plan.pdf").dataBase64,
        "base64",
      ),
      Buffer.from([0, 1, 2, 255]),
    );
    await symlink(join(root, "suivi.md"), join(root, "link.md"));
    await assert.rejects(readDirectory(root), /symboliques/);
  },
);

test(
  "directory imports fail closed on platforms without descriptor-confined traversal",
  { skip: process.platform === "linux" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "cahier-import-unsupported-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, "document.md"), "Document local de test.");
    await assert.rejects(readDirectory(root), /Linux.*\/proc\/self\/fd.*ZIP/);
  },
);

test(
  "directory imports enforce the per-file byte limit",
  { skip: process.platform !== "linux" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "cahier-import-limit-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "document.txt");
    const limit = 10 * 1024 * 1024;
    await writeFile(file, Buffer.alloc(limit, 0x61));
    const [record] = await readDirectory(root);
    assert.equal(Buffer.from(record.dataBase64, "base64").length, limit);
    await writeFile(file, Buffer.alloc(limit + 1, 0x61));
    await assert.rejects(readDirectory(root), /10 Mo/);
  },
);

function zip(name, size = 8) {
  return execFileSync("python3", [
    "-c",
    'import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED); z.writestr(sys.argv[1],"a"*int(sys.argv[2])); z.close(); sys.stdout.buffer.write(b.getvalue())',
    name,
    String(size),
  ]);
}
test("ZIP import preserves paths and rejects traversal, corrupt files and oversized expansions", async () => {
  const records = await readZip(zip("sources/test.md"));
  assert.equal(records[0].sourceKey, "sources/test.md");
  assert.equal(records[0].origin, FILE_IMPORT_ORIGIN);
  await assert.rejects(readZip(zip("../escape.md")));
  await assert.rejects(readZip(zip("large.md", 11 * 1024 * 1024)), /limites/);
  await assert.rejects(readZip(Buffer.from("not a zip")), /invalide/);
});

test("ZIP import checks decompressed CRC for stored and deflated entries", async () => {
  for (const compression of [0, 8]) {
    const archive = execFileSync("python3", [
      "-c",
      'import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,"w",int(sys.argv[1])); z.writestr("audit.md","Texte original fictif"); z.close(); sys.stdout.buffer.write(b.getvalue())',
      String(compression),
    ]);
    const [record] = await readZip(archive);
    assert.equal(
      Buffer.from(record.dataBase64, "base64").toString(),
      "Texte original fictif",
    );
    // Preserve a valid stream and sizes, but contradict the ZIP's checksum.
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(central > 0);
    archive[central + 16] ^= 1;
    await assert.rejects(readZip(archive), /CRC/);
  }
});
