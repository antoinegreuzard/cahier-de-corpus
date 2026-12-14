import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("6781-file legacy checkpoint: counters backfill once and bounded status queries replace full scans", async (t) => {
  const counters = stripTypeScriptTypes(
    readFileSync(
      new URL("../../server/corpus-counters.ts", import.meta.url),
      "utf8",
    ),
  ).replace(/\bexport /g, "");
  const script = `import {DurableObject} from 'cloudflare:workers';
    ${counters}
    export class Probe extends DurableObject {
      async fetch() {
        const sql=this.ctx.storage.sql;
        let reads=0;
        const query=(q,args=[])=>{const c=sql.exec(q,...args);const rows=c.toArray();reads+=c.rowsRead;return rows;};
        const db={exec:q=>{query(q);},prepare:q=>({get:(...a)=>query(q,a)[0],all:(...a)=>query(q,a),run:(...a)=>{query(q,a);}})};
        sql.exec("CREATE TABLE corpus_blobs(key TEXT PRIMARY KEY,bytes INTEGER NOT NULL); CREATE TABLE corpus_blob_uploads(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL); CREATE TABLE corpus_entries(run_id TEXT,library_id TEXT,metadata TEXT,sha256 TEXT,PRIMARY KEY(run_id,library_id));");
        sql.exec("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<6781) INSERT INTO corpus_entries SELECT 'run',printf('%05d',x),'metadata',CASE WHEN x<=6771 THEN 'hash' ELSE NULL END FROM n");
        sql.exec("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<6771) INSERT INTO corpus_blobs SELECT printf('%05d',x),100 FROM n");
        reads=0;query("SELECT sum(bytes) FROM corpus_blobs");const oldStorageReads=reads;
        reads=0;query("SELECT metadata FROM corpus_entries WHERE run_id='run' AND sha256 IS NULL ORDER BY library_id LIMIT 100");const oldMissingReads=reads;
        initializeStorageCounters(db); initializeProgressCounters(db);
        reads=0;const first=corpusProgress(db,'run');const migrationReads=reads;
        reads=0;const bytes=corpusStorageBytes(db), progress=corpusProgress(db,'run');
        const missing=query("SELECT metadata FROM corpus_entries WHERE run_id='run' AND sha256 IS NULL ORDER BY library_id LIMIT 100");const statusReads=reads;
        reads=0;initializeStorageCounters(db);initializeProgressCounters(db);const restartReads=reads;
        this.ctx.storage.transactionSync(()=>sql.exec("UPDATE corpus_entries SET sha256='new' WHERE run_id='run' AND library_id='06772'"));
        const received=corpusProgress(db,'run').received;
        try {this.ctx.storage.transactionSync(()=>{sql.exec("DELETE FROM corpus_entries WHERE run_id='run' AND library_id='06772'");throw Error('abort');});}catch{}
        const rolledBack=corpusProgress(db,'run').received;
        sql.exec("DELETE FROM corpus_blobs WHERE key='00001'");
        return Response.json({oldStorageReads,oldMissingReads,migrationReads,statusReads,restartReads,bytes,first,progress,missing:missing.length,received,rolledBack,afterPurge:corpusStorageBytes(db)});
      }
    }
    export default {fetch(r,e){return e.PROBE.get(e.PROBE.idFromName('test')).fetch(r);}};`;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: "2026-10-24",
      durableObjects: { PROBE: { className: "Probe", useSQLite: true } },
      cf: false,
    }),
  );
  t.after(() => mf.dispose());
  const result = await (await mf.dispatchFetch("http://localhost")).json();
  assert.ok(result.oldStorageReads >= 6771);
  assert.ok(result.oldMissingReads >= 6781);
  assert.ok(result.migrationReads < 7000);
  assert.ok(result.statusReads < 50, JSON.stringify(result));
  assert.ok(result.restartReads < 50, JSON.stringify(result));
  assert.equal(result.bytes, 677100);
  assert.deepEqual(result.progress, { total: 6781, received: 6771 });
  assert.deepEqual(result.first, result.progress);
  assert.equal(result.missing, 10);
  assert.equal(result.received, 6772);
  assert.equal(result.rolledBack, 6772);
  assert.equal(result.afterPurge, 677000);
  t.diagnostic(JSON.stringify(result));
});
