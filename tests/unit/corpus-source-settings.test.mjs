import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse, serialize } from "parse5";
import { saveOneDriveToken } from "../../server/corpus-sources/credentials.ts";
import { configuredRemoteCorpusSource } from "../../server/corpus-sources/remote.ts";
import { collectFolderInventory } from "../../server/corpus-sources/source.ts";
import { boundedHtml } from "../../server/html-limits.ts";

const settings = {
  "google-drive": {
    CORPUS_GOOGLE_CREDENTIALS: "{}",
    CORPUS_GOOGLE_FOLDER_ID: "dossier",
  },
  onedrive: {
    CORPUS_ONEDRIVE_DRIVE_ID: "lecteur",
    CORPUS_ONEDRIVE_FOLDER_ID: "dossier",
    CORPUS_ONEDRIVE_CLIENT_ID: "client",
    CORPUS_ONEDRIVE_CLIENT_SECRET: "secret-fictif",
    CORPUS_ONEDRIVE_STATE_KEY: Buffer.alloc(32, 1).toString("base64url"),
  },
  s3: {
    CORPUS_S3_REGION: "eu-west-3",
    CORPUS_S3_BUCKET: "corpus-fictif",
    AWS_ACCESS_KEY_ID: "fictif",
    AWS_SECRET_ACCESS_KEY: "fictif",
  },
};

test("each remote source starts with its settings and names a missing one", () => {
  const options = {
    oneDriveTokenStorage: { load: async () => null, save: async () => {} },
    fetcher: () => assert.fail("La configuration ne doit rien demander."),
  };
  for (const [kind, env] of Object.entries(settings)) {
    const source = configuredRemoteCorpusSource(
      { CORPUS_SOURCE: kind, ...env },
      options,
    );
    assert.equal(source.kind, kind);
    for (const name of Object.keys(env))
      assert.throws(
        () =>
          configuredRemoteCorpusSource(
            { CORPUS_SOURCE: kind, ...env, [name]: "" },
            options,
          ),
        new RegExp(`CORPUS_SOURCE_MISSING_${name}$`),
      );
  }
  assert.throws(
    () =>
      configuredRemoteCorpusSource({
        CORPUS_SOURCE: "onedrive",
        ...settings.onedrive,
      }),
    /CORPUS_SOURCE_ONEDRIVE_STATE_REQUIRED/,
  );
  for (const kind of ["work", "directory"])
    assert.equal(configuredRemoteCorpusSource({ CORPUS_SOURCE: kind }), null);
});

test("a folder inventory follows subfolders and refuses the same folder twice", async () => {
  const entry = (path) => ({
    id: path,
    path,
    revision: "1",
    modifiedAt: null,
    mime: "text/plain",
    bytes: 1,
  });
  const scan = (tree) => ({
    root: async () => ({ id: "racine", path: "" }),
    page: async ({ id }) => ({ entries: [], folders: [], ...tree[id] }),
  });
  const notes = { id: "notes", path: "Notes/" };
  const inventory = await collectFolderInventory(
    scan({
      racine: { entries: [entry("a.txt")], folders: [notes] },
      notes: { entries: [entry("Notes/b.txt")] },
    }),
  );
  assert.deepEqual(
    inventory.map(({ path }) => path),
    ["a.txt", "Notes/b.txt"],
  );
  await assert.rejects(
    collectFolderInventory(
      scan({
        racine: { folders: [notes] },
        // A shortcut leading back to a folder already read.
        notes: { folders: [{ id: "racine", path: "Notes/Retour/" }] },
      }),
    ),
    /CORPUS_SOURCE_DUPLICATE_ID_OR_PATH/,
  );
});

test("a OneDrive token that cannot be stored is reported without leaving a copy", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "cahier-token-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const occupied = join(directory, "occupé");
  await writeFile(occupied, "fichier");
  await assert.rejects(
    saveOneDriveToken(join(occupied, "token"), "jeton-fictif"),
    /CORPUS_SOURCE_TOKEN_STORAGE_FAILED/,
  );
  assert.deepEqual(await readdir(directory), ["occupé"]);
  assert.equal(await readFile(occupied, "utf8"), "fichier");
});

test("counting HTML nodes does not change the tree, even around a table", () => {
  const html =
    "<p>Avant<table>déplacé<!-- note --> encore<tr><td>Cellule</table>Après";
  const refuse = () => new Error("HTML trop volumineux");
  assert.equal(
    serialize(parse(html, boundedHtml(100, refuse))),
    serialize(parse(html)),
  );
  assert.throws(() => parse(html, boundedHtml(3, refuse)), /trop volumineux/);
});
