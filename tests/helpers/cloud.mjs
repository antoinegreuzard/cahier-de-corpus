import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const workerName = "cahier-de-corpus";
const archiveClass = "CahierArchive";
const archiveName = "cahier-de-corpus";

/** @param {Miniflare} mf */
export function inspectArchive(mf) {
  return mf.unsafeGetDurableObjectStorage(workerName, archiveClass, {
    name: archiveName,
  });
}

/** @param {{port?: number, persistence?: string, archiveObject?: string, archiveNamespace?: string, admin?: string, reader?: string, oauth?: Record<string, string>, probe?: boolean, wrapper?: string, coverage?: boolean, r2?: boolean, outboundService?: (request: Request) => Promise<Response>}} [options] */
export function createCloud({
  port,
  persistence,
  archiveObject = archiveName,
  archiveNamespace = `${archiveObject}-${archiveClass}`,
  admin = randomBytes(32).toString("hex"),
  reader = randomBytes(32).toString("hex"),
  oauth = {},
  outboundService,
  probe = false,
  // Main module placed around the compiled Worker, which it imports as "./index.js".
  wrapper,
  r2 = false,
  coverage = process.env.CAHIER_WORKER_COVERAGE === "true",
} = {}) {
  const bundle = coverage
    ? ".local/coverage-worker/index.js"
    : ".local/worker-bundle/index.js";
  const options = convertV4MiniflareOptions({
    name: workerName,
    modules: wrapper
      ? [
          { type: "ESModule", path: "wrapper.js", contents: wrapper },
          {
            type: "ESModule",
            path: "index.js",
            contents: readFileSync(bundle, "utf8"),
          },
        ]
      : true,
    ...(coverage ? { inspectorPort: 0, inspectorHost: "127.0.0.1" } : {}),
    ...(wrapper
      ? {}
      : probe
        ? {
            script: readFileSync(bundle, "utf8").replace(
              "  async corpusOperation(operation, args) {",
              `  async readingDiagnostics() { await this.ready; return { databaseBytes: this.ctx.storage.sql.databaseSize, metrics: this.store.db.metrics(), alarm: await this.ctx.storage.getAlarm() }; }
  async readingHistoryProbe() { await this.ready; const sql=this.ctx.storage.sql, current=this.store.getSetting('corpusPublished'); this.ctx.storage.transactionSync(()=>{for(let i=0;i<100;i++){const id='probe-history-'+i; sql.exec("INSERT INTO corpus_runs(id,manifest_hash,state,created_at) VALUES(?,?,'published','2026-01-01T00:00:00Z')",id,id);sql.exec("INSERT INTO corpus_entries(run_id,library_id,path,metadata,fingerprint,sha256,version) SELECT ?,library_id,path,metadata,fingerprint,sha256,version FROM corpus_entries WHERE run_id=?",id,current);}}); }
  async corpusOperation(operation, args) {`,
            ),
          }
        : { scriptPath: bundle }),
    compatibilityDate: "2026-10-24",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    kvNamespaces: ["OAUTH_KV"],
    ...(r2 ? { r2Buckets: ["CORPUS_R2"] } : {}),
    bindings: {
      CAHIER_ADMIN_TOKEN: admin,
      CAHIER_VIEWER_TOKEN: reader,
      CAHIER_ARCHIVE_OBJECT_NAME: archiveObject,
      SECURE_COOKIES: "false",
      PUBLIC_APP_ORIGIN: "https://cahier.example.test",
      ...oauth,
    },
    durableObjects: {
      ARCHIVE: {
        className: archiveClass,
        useSQLite: true,
        // Keep the Durable Object id and on-disk database from dev:corpus.
        ...(persistence ? { unsafeUniqueKey: archiveNamespace } : {}),
      },
    },
    assets: {
      directory: "public",
      binding: "ASSETS",
      run_worker_first: true,
      routerConfig: { has_user_worker: true },
    },
    cf: false,
    ...(outboundService ? { outboundService } : {}),
    ...(port ? { port, host: "127.0.0.1" } : {}),
  });
  if (persistence) options.resourcePersistencePath = persistence;
  options.telemetry = { enabled: false };
  options.unsafeInspectDurableObjects = true;
  const mf = new Miniflare(options);
  if (coverage) {
    const dispose = mf.dispose.bind(mf);
    let disposed = false;
    mf.dispose = async () => {
      if (disposed) return;
      disposed = true;
      try {
        const { collectWorker } =
          await import("../../scripts/test-coverage/worker.mjs");
        await collectWorker(mf, workerName);
      } finally {
        await dispose();
      }
    };
  }
  return { mf, admin, reader };
}
