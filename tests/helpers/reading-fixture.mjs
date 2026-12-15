import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
export function readingFixture(store) {
  const corpus = createCorpus(store),
    blobs = createCorpusBlobs(store.db);
  let revision = 0;
  async function publish(entries, release = true) {
    revision++;
    const bodies = entries.map(([path, body]) => ({
      path,
      body: Buffer.from(body),
    }));
    const files = bodies.map((f, i) => ({
      libraryId: `libfile_${i}`,
      path: f.path,
      transportId: `file_${revision}_${i}`,
      revision: String(revision),
      bytes: f.body.length,
      modifiedAt: `2026-10-${String(20 + revision).padStart(2, "0")}T10:00:00.000Z`,
      mime: null,
    }));
    const manifest = {
      schema_version: 3,
      folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
      complete: true,
      files,
    };
    const run = corpus.begin(manifest).run.id;
    for (let i = 0; i < files.length; i++) {
      const hash = sha(bodies[i].body);
      await blobs.put(
        `sha256/${hash}`,
        new Response(bodies[i].body).body,
        bodies[i].body.length,
      );
      corpus.received(run, files[i].libraryId, files[i], hash);
    }
    corpus.commit(run, manifest);
    if (release) corpus.publishNow(run);
    return run;
  }
  return { corpus, blobs, publish };
}
