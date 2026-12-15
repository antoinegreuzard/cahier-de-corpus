// Local-only measurement: user originals stay in a disposable Miniflare instance.
// Usage: node scripts/measure-reading-index.mjs /absolute/sample.json /absolute/report.json
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { cloudReading } from "../tests/helpers/cloud-reading.mjs";
const sample = JSON.parse(readFileSync(process.argv[2], "utf8"));
const cloud = await cloudReading(sample);
try {
  await cloud.publish();
  const before = await cloud.stub.readingDiagnostics();
  await cloud.request("/api/admin/search-index", { action: "enable" });
  let status;
  const batches = [];
  for (let i = 0; i < Math.ceil(sample.length / 8) + 2; i++) {
    const start = performance.now();
    status = await cloud.request("/api/admin/search-index", { action: "step" });
    batches.push(Math.round(performance.now() - start));
    if (status.complete || status.paused) break;
  }
  const after = await cloud.stub.readingDiagnostics();
  const searches = [];
  for (const q of [
    "archives",
    "lettres",
    "comparaison",
    "repérage",
    "protocole",
    "chiffrement",
    "absentuniquexx",
  ]) {
    const a = await cloud.stub.readingDiagnostics(),
      start = performance.now();
    const result = await cloud.request(
      "/api/document-catalog?" + new URLSearchParams({ q, scope: "content" }),
    );
    const b = await cloud.stub.readingDiagnostics();
    searches.push({
      q,
      results: result.total,
      ms: Math.round(performance.now() - start),
      reads: b.metrics.reads - a.metrics.reads,
      writes: b.metrics.writes - a.metrics.writes,
    });
  }
  await cloud.publish(true);
  let updated;
  for (let i = 0; i < Math.ceil(sample.length / 8) + 3; i++) {
    updated = await cloud.request("/api/admin/search-index", {
      action: "step",
    });
    if (updated.complete || updated.paused) break;
  }
  const report = {
    at: new Date().toISOString(),
    runtime: "Cloudflare workerd SQLite / Miniflare local",
    sampleFiles: sample.length,
    sourceBytes: sample.reduce((n, f) => n + Buffer.byteLength(f.body), 0),
    index: status,
    indexDatabaseBytes: after.databaseBytes - before.databaseBytes,
    batchMs: batches,
    searches,
    oneFileUpdate: {
      reads: updated.reads - status.reads,
      writes: updated.writes - status.writes,
      indexed: updated.indexed,
      paused: updated.paused,
    },
  };
  writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally {
  await cloud.mf.dispose();
}
