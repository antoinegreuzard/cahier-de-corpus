import assert from "node:assert/strict";
import test from "node:test";
import { blobKey } from "../../server/corpus-blobs.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { openStore } from "../../server/store.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { createCorpusR2Rollout } from "../../worker/corpus-r2-rollout.ts";

test("one additional pilot upload uses R2 while the two published ZIPs determine readiness", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const corpus = createCorpus(store);
  const sqlite = createCorpusBlobs(store.db);
  const pilotFileIds = ["libfile_zip03", "libfile_zip04"];
  const pdf = "libfile_pdf";
  const other = "libfile_other";
  const settings = {
    phase: "pilot",
    pilotFileIds,
    pilotUploadFileId: pdf,
    limits: { bytes: 1024, classA: 10, classB: 10 },
    accountUsage: {
      bytes: 0,
      classA: 0,
      classB: 0,
      reviewedAt: "2026-01-01T00:00:00Z",
    },
  };
  const rollout = createCorpusR2Rollout(
    store,
    sqlite,
    {},
    JSON.stringify(settings),
    () => {},
  );
  const now = new Date("2026-10-25T21:00:00Z");
  const entries = [
    { libraryId: pilotFileIds[0], filename: "03.zip", mime: "application/zip" },
    { libraryId: pilotFileIds[1], filename: "04.zip", mime: "application/zip" },
    { libraryId: pdf, filename: "book.pdf", mime: "application/pdf" },
    { libraryId: other, filename: "other.txt", mime: "text/plain" },
  ];
  const files = entries.map(({ libraryId, filename, mime }) => ({
    libraryId,
    path: "Sources/" + filename,
    transportId: "file_" + filename,
    revision: "1",
    bytes: Buffer.byteLength(filename),
    modifiedAt: now.toISOString(),
    mime,
  }));
  const digests = entries.map(({ filename }) => sha(filename));
  const manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  const run = corpus.begin(manifest, now).run.id;
  for (const [i, file] of manifest.files.entries())
    corpus.received(run, file.libraryId, file, digests[i]);
  corpus.commit(run, manifest, now);
  assert.equal(corpus.publishDue(now), run);

  assert.deepEqual(rollout.sqliteForecastExclusions(), [...pilotFileIds, pdf]);
  const key = blobKey(digests[2]);
  assert.notEqual(rollout.writer(pdf, key), sqlite);
  assert.equal(rollout.writer(other, blobKey(digests[3])), sqlite);

  const recordR2 = (index) =>
    store.db
      .prepare("INSERT INTO corpus_r2_objects VALUES (?, ?, ?)")
      .run(blobKey(digests[index]), digests[index], files[index].bytes);
  recordR2(2);
  recordR2(0);
  assert.equal(rollout.snapshot().pilotReady, false);
  assert.deepEqual(await rollout.execute("copy"), { copied: false });
  recordR2(1);
  const withoutException = createCorpusR2Rollout(
    store,
    sqlite,
    {},
    JSON.stringify({ ...settings, pilotUploadFileId: undefined }),
    () => {},
  );
  assert.equal(withoutException.snapshot().pilotReady, true);
  assert.deepEqual(withoutException.sqliteForecastExclusions(), pilotFileIds);
  assert.notEqual(withoutException.writer(pdf, key), sqlite);
  assert.equal(withoutException.writer(pdf, blobKey(sha("new PDF"))), sqlite);
});
