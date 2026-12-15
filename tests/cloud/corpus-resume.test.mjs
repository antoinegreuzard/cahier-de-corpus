import test from "node:test";
import assert from "node:assert/strict";
import { createCloud, inspectArchive } from "../helpers/cloud.mjs";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { sha } from "../../server/corpus.ts";

test("6776-file resume reuses 6770 originals, batches metadata and writes only changed versions", async (t) => {
  const files = Array.from({ length: 6773 }, (_, i) => ({
    libraryId: `libfile_${String(i).padStart(5, "0")}`,
    path: `Sources/Comparaisons/Repérage des lettres/source-${i}.txt`,
    transportId: `file_original_${i}`,
    revision: null,
    bytes: 1,
    modifiedAt: "2026-10-24T15:00:00Z",
    mime: "text/plain",
  }));
  let manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  const { mf, admin } = createCloud({
    oauth: { CAHIER_CORPUS_FOLDER_ID: manifest.folder.id },
    outboundService: async (req) =>
      req.url.endsWith("/manifest")
        ? Response.json(manifest)
        : new Response("b"),
  });
  t.after(() => mf.dispose());
  const ns = await mf.getDurableObjectNamespace("ARCHIVE");
  const stub = ns.get(ns.idFromName("cahier-de-corpus"));
  const url = "https://files.example.test/manifest";
  const first = await stub.corpusOperation("begin", { url });
  assert.ok(first.run, first.error);
  const sql = await inspectArchive(mf);
  // Seed already verified originals. corpus.test.mjs covers actual byte streams,
  // SHA checks and publication; this fixture exercises metadata at corpus scale.
  await sql.exec(
    "UPDATE corpus_entries SET sha256=? WHERE run_id=?",
    sha("a"),
    first.run.id,
  );
  const firstReceipt = await stub.corpusOperation("commit", {
    runId: first.run.id,
    url,
  });
  assert.equal(firstReceipt.changed, 6773);
  manifest = structuredClone(manifest);
  for (const f of manifest.files.slice(0, 3)) {
    f.transportId += "_new";
    f.modifiedAt = "2026-10-25T08:00:00Z";
  }
  for (let i = 0; i < 3; i++)
    manifest.files.push({
      ...files[i],
      libraryId: `libfile_new${i}`,
      path: `Notes/nouvelle-${i}.txt`,
      transportId: `file_new_${i}`,
    });
  await sql.exec(`CREATE TABLE probe_writes(kind TEXT PRIMARY KEY,n INTEGER);
    INSERT INTO probe_writes VALUES ('progress',0),('version',0),('entries',0);
    CREATE TRIGGER probe_progress AFTER UPDATE ON corpus_progress BEGIN UPDATE probe_writes SET n=n+1 WHERE kind='progress'; END;
    CREATE TRIGGER probe_version AFTER UPDATE OF version ON corpus_entries BEGIN UPDATE probe_writes SET n=n+1 WHERE kind='version'; END;
    CREATE TRIGGER probe_entry AFTER INSERT ON corpus_entries BEGIN UPDATE probe_writes SET n=n+1 WHERE kind='entries'; END;`);
  const start = performance.now();
  const next = await stub.corpusOperation("begin", { url });
  const beginMs = Math.round(performance.now() - start);
  assert.ok(next.run, next.error);
  assert.deepEqual(next.counts, { total: 6776, received: 6770 });
  assert.equal(next.missing.length, 6);
  assert.equal(
    (await stub.corpusOperation("begin", { url })).run.id,
    next.run.id,
  );
  const counter = async (kind) =>
    (await sql.exec("SELECT n FROM probe_writes WHERE kind=?", kind))[0].n;
  assert.equal(await counter("progress"), 0);
  assert.equal(await counter("entries"), 6776);
  const overview = async () =>
    (
      await mf.dispatchFetch("http://localhost/api/overview", {
        headers: { authorization: `Bearer ${admin}` },
      })
    ).json();
  const pending = (await overview()).librarySync;
  assert.equal(pending.method, "work");
  assert.equal(pending.lastCompletedAt, firstReceipt.completedAt);
  assert.deepEqual(pending.active, {
    runId: next.run.id,
    total: 6776,
    received: 6770,
  });
  assert.equal(pending.lastAttempt.outcome, "success");
  const premature = await stub.corpusOperation("commit", {
    runId: next.run.id,
    url,
  });
  assert.equal(premature.error, "CORPUS_INCOMPLETE");
  assert.equal(
    (await overview()).librarySync.lastAttempt.code,
    "CORPUS_INCOMPLETE",
  );
  for (const f of next.missing) {
    const uploaded = await stub.corpusOperation("file", {
      runId: next.run.id,
      libraryId: f.libraryId,
      metadataAfter: f,
      sha256: sha("b"),
      url: "https://files.example.test/file",
    });
    assert.equal(uploaded.received, true, uploaded.error);
  }
  const commitStart = performance.now();
  const receipt = await stub.corpusOperation("commit", {
    runId: next.run.id,
    url,
  });
  const commitMs = Math.round(performance.now() - commitStart);
  assert.equal(receipt.changed, 6);
  assert.equal(await counter("version"), 6);
  assert.equal(await counter("progress"), 6);
  const same = await stub.corpusOperation("begin", { url });
  assert.equal(same.run.id, next.run.id);
  assert.equal(same.missing.length, 0);
  const replay = await stub.corpusOperation("commit", {
    runId: same.run.id,
    url,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.notify, false);
  assert.equal(await counter("entries"), 6776);
  assert.equal(await counter("version"), 6);
  assert.equal((await overview()).librarySync.active, null);
  const indexes = await sql.exec("PRAGMA index_list(corpus_entries)");
  assert.equal(
    indexes.some((index) => index.name === "corpus_paths"),
    false,
  );
  const plan = await sql.exec(
    "EXPLAIN QUERY PLAN SELECT * FROM corpus_entries WHERE run_id=? AND path=?",
    next.run.id,
    files[0].path,
  );
  assert.match(plan[0].detail, /USING INDEX sqlite_autoindex_corpus_entries/);
  t.diagnostic(
    JSON.stringify({
      files: 6776,
      reused: 6770,
      missing: 6,
      beginMs,
      commitMs,
      updatedVersions: 6,
    }),
  );
});
