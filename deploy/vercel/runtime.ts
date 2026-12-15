import { start } from "workflow/api";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { hostedCorpusSourceFromEnv } from "../../server/portable/hosted-source.ts";
import { createPortableRuntime } from "../../server/portable/runtime.ts";
import { configuredAccessKeys } from "../../shared/access-keys.ts";
import { vercelBlobStore } from "./blob-store.ts";
import { corpusWorkflow } from "./corpus-workflow.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`VERCEL_API_MISSING_${name}`);
  return value;
}

async function openRuntime() {
  const { adminToken, readerToken } = configuredAccessKeys(process.env);
  if (!adminToken || !readerToken)
    throw new Error("VERCEL_ACCESS_KEYS_REQUIRED");
  const publicOrigin = required("PUBLIC_APP_ORIGIN");
  if (process.env.VERCEL === "1" && !publicOrigin.startsWith("https://"))
    throw new Error("VERCEL_API_REQUIRES_PUBLIC_HTTPS_ORIGIN");
  const blobs = vercelBlobStore(required("BLOB_READ_WRITE_TOKEN"));
  const engine = process.env.CAHIER_DATABASE_ENGINE || "sqlite";
  if (engine !== "sqlite" && engine !== "postgres" && engine !== "mariadb")
    throw new Error("VERCEL_API_UNSUPPORTED_DATABASE");
  const db = openPortableDatabase({
    driver: engine === "sqlite" ? "libsql" : engine,
    url: required("CAHIER_DATABASE_URL"),
    authToken: process.env.CAHIER_DATABASE_AUTH_TOKEN,
  });
  try {
    return await createPortableRuntime({
      db,
      blobs,
      source: hostedCorpusSourceFromEnv(
        { ...process.env, CORPUS_SOURCE: process.env.CORPUS_SOURCE },
        db,
      ),
      adminToken,
      readerToken,
      publicOrigin,
      previousNamespace: process.env.CAHIER_PREVIOUS_NAMESPACE,
      previousImportOrigin: process.env.CAHIER_PREVIOUS_IMPORT_ORIGIN,
      linkRoots: process.env.CAHIER_CORPUS_LINK_ROOTS,
      ingestToken: process.env.CAHIER_INGEST_TOKEN,
      storageLimit: process.env.CAHIER_CORPUS_STORAGE_LIMIT,
      wakeJob: async () => {
        await start(corpusWorkflow, [null]);
      },
    });
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

let runtime: ReturnType<typeof openRuntime> | undefined;
export function getVercelRuntime() {
  runtime ??= openRuntime().catch((error: unknown) => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}

export async function servePortableRequest(request: Request) {
  try {
    return await (await getVercelRuntime()).fetch(request);
  } catch {
    console.error("VERCEL_PORTABLE_API_UNAVAILABLE");
    return Response.json(
      { error: "API indisponible." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
