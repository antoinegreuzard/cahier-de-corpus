import test from "node:test";
import assert from "node:assert/strict";
import { cloudReading } from "../helpers/cloud-reading.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("cold publication alarms resume only their queued entries without reading historical manifests", async (t) => {
  const persistence = await mkdtemp(join(tmpdir(), "cahier-reading-cold-"));
  const sample = Array.from({ length: 24 }, (_, i) => ({
    path: `texte${String(i).padStart(2, "0")}.txt`,
    body: `Comparaison ${i}`,
  }));
  const options = {
    persistence,
    admin: "a".repeat(64),
    reader: "b".repeat(64),
    oauth: {
      CAHIER_CORPUS_STORAGE_LIMIT: "1048576",
      CAHIER_CORPUS_DATABASE_LIMIT: "67108864",
      CAHIER_INDEX_TEXT_LIMIT: "32768",
      CAHIER_INDEX_DAILY_READ_LIMIT: "12000",
      CAHIER_INDEX_DAILY_WRITE_LIMIT: "5000",
    },
  };
  let cloud = await cloudReading(sample, options);
  t.after(async () => {
    await cloud.mf.dispose();
    await rm(persistence, { recursive: true, force: true });
  });
  await cloud.publish();
  const { corpusStorage } = await cloud.request("/api/admin/status");
  assert.equal(corpusStorage.fileLimit, 1048576);
  assert.equal(corpusStorage.databaseLimit, 67108864);
  await cloud.stub.readingHistoryProbe();
  await cloud.request("/api/admin/search-index", { action: "enable" });
  for (let batch = 0; batch < 3; batch++) {
    await cloud.mf.dispose();
    cloud = await cloudReading(sample, options);
    const before = await cloud.stub.readingDiagnostics();
    await cloud.stub.publishDue();
    const after = await cloud.stub.readingDiagnostics();
    const status = await cloud.request("/api/search-index");
    assert.deepEqual(status.limits, {
      fileBytes: 262144,
      textBytes: 32768,
      dailyReads: 12000,
      dailyWrites: 5000,
    });
    assert.equal(status.cursor, (batch + 1) * 8, JSON.stringify(status));
    assert.equal(status.paused, "");
    assert.ok(
      after.metrics.reads - before.metrics.reads < 1000,
      `Cold alarm read ${after.metrics.reads - before.metrics.reads} rows`,
    );
    assert.ok(status.reads < 1000, JSON.stringify(status));
    assert.ok(after.alarm > Date.now());
  }
  assert.equal((await cloud.request("/api/search-index")).complete, true);
  await cloud.request("/api/document-catalog");
  await cloud.mf.dispose();
  cloud = await cloudReading(sample, options);
  const before = await cloud.stub.readingDiagnostics();
  assert.equal((await cloud.request("/api/document-catalog")).total, 24);
  const after = await cloud.stub.readingDiagnostics();
  assert.ok(
    after.metrics.reads - before.metrics.reads < 1000,
    "Cold catalogue must reuse the persisted historical summary",
  );
  assert.equal(after.metrics.writes, before.metrics.writes);
});
test("Durable SQLite FTS5: measured bounded writes, safe queries, publication alarm and incremental update", async (t) => {
  const sample = Array.from({ length: 24 }, (_, i) => ({
    path: i === 0 ? "audit.md" : `Sources/texte${i}.txt`,
    body:
      `# Étude ${i}\nUn rapprochement de lettres inédit. ${i === 0 ? "[source](Sources/texte1.txt)" : ""}\n` +
      "Comparaisons et repérages. ".repeat(100),
  }));
  const cloud = await cloudReading(sample);
  t.after(() => cloud.mf.dispose());
  await cloud.publish();
  const baseline = await cloud.stub.readingDiagnostics();
  await cloud.request("/api/admin/search-index", { action: "enable" });
  let status;
  for (let i = 0; i < 10; i++) {
    status = await cloud.request("/api/admin/search-index", { action: "step" });
    if (status.complete || status.paused) break;
  }
  assert.equal(status.complete, true, JSON.stringify(status));
  assert.equal(status.indexed, 24);
  assert.equal(status.snapshotCurrent, true);
  assert.equal(status.cleanupPending, false);
  const relations = await cloud.request("/api/corpus/relations?path=audit.md");
  assert.deepEqual(relations.coverage.outgoing, []);
  assert.deepEqual(relations.coverage.incoming, []);
  const docs = await cloud.request("/api/document-catalog");
  await cloud.request("/api/admin/home-documents", {
    ids: [docs.documents[2].id, docs.documents[0].id],
  });
  const selected = await cloud.request("/api/home-documents");
  assert.deepEqual(
    selected.documents.map((d) => d.id),
    [docs.documents[2].id, docs.documents[0].id],
  );
  assert.ok(status.writes < 1000);
  assert.ok(status.reads < 2000);
  const built = await cloud.stub.readingDiagnostics();
  assert.ok(built.databaseBytes - baseline.databaseBytes < 2 * 1024 * 1024);
  assert.ok(built.alarm > Date.now());
  const result = await cloud.request(
    "/api/document-catalog?q=inedit&scope=content&format=md",
  );
  assert.equal(result.total, 1);
  assert.match(result.documents[0].excerpt, /inédit/);
  const before = await cloud.stub.readingDiagnostics();
  await cloud.request("/api/document-catalog?q=rapprochement&scope=content");
  const after = await cloud.stub.readingDiagnostics();
  assert.ok(after.metrics.reads - before.metrics.reads < 500);
  assert.equal(after.metrics.writes, before.metrics.writes);
  await cloud.stub.readingHistoryProbe();
  const historicalBefore = await cloud.stub.readingDiagnostics();
  await cloud.request("/api/document-catalog?q=rapprochement&scope=content");
  const historicalAfter = await cloud.stub.readingDiagnostics();
  assert.ok(
    historicalAfter.metrics.reads - historicalBefore.metrics.reads <=
      after.metrics.reads - before.metrics.reads + 5,
    "Search must not scan the 100 historical copies of each file",
  );
  const oldWrites = status.writes;
  await cloud.publish(true);
  for (let i = 0; i < 10; i++) {
    status = await cloud.request("/api/admin/search-index", { action: "step" });
    if (status.complete || status.paused) break;
  }
  assert.equal(status.complete, true);
  assert.equal(status.indexed, 24);
  assert.ok(status.writes - oldWrites < 300);
  assert.equal(
    (
      await cloud.request(
        "/api/document-catalog?q=changementuniquesingulier&scope=content",
      )
    ).total,
    1,
  );
  assert.equal(
    (await cloud.request("/api/corpus/relations?path=audit.md")).outgoing[0]
      .state,
    "available",
  );
  t.diagnostic(
    JSON.stringify({
      files: status.indexed,
      indexBytes: built.databaseBytes - baseline.databaseBytes,
      initialWrites: oldWrites,
      searchReads: after.metrics.reads - before.metrics.reads,
      updateWrites: status.writes - oldWrites,
    }),
  );
});
