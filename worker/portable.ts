import { DurableObject } from "cloudflare:workers";
import type { RemoteCorpusSourceEnv } from "../server/corpus-sources/remote.ts";
import { CORPUS_FILE_LIMIT } from "../server/corpus.ts";
import type { SqlDatabase } from "../server/portable-db/database.ts";
import { openDurableSqlite } from "../server/portable-db/durable.ts";
import { openMariaDbDatabase } from "../server/portable-db/mariadb.ts";
import { openPostgresDatabase } from "../server/portable-db/postgres.ts";
import type { PortableBlobStore } from "../server/portable/blobs.ts";
import { hostedCorpusSourceFromEnv } from "../server/portable/hosted-source.ts";
import {
  cachePortableInitialization,
  createPortableRuntime,
  type PortableRuntimeInitialization,
} from "../server/portable/runtime.ts";
import {
  configuredAccessKeys,
  type AccessKeyEnv,
} from "../shared/access-keys.ts";

type Environment = RemoteCorpusSourceEnv &
  AccessKeyEnv & {
    CAHIER_DATABASE_ENGINE?: string;
    CAHIER_HYPERDRIVE?: { connectionString: string };
    CAHIER_ARCHIVE: DurableObjectNamespace<CahierCorpus>;
    CAHIER_ORIGINALS: R2Bucket;
    CAHIER_INGEST_TOKEN?: string;
    CAHIER_PREVIOUS_NAMESPACE?: string;
    CAHIER_PREVIOUS_IMPORT_ORIGIN?: string;
    CAHIER_CORPUS_LINK_ROOTS?: string;
    CAHIER_CORPUS_STORAGE_LIMIT?: string;
    CORPUS_SOURCE_ID?: string;
    PUBLIC_APP_ORIGIN: string;
  };
type Runtime = Awaited<ReturnType<typeof createPortableRuntime>>;
const MULTIPART_BYTES = 8 * 1024 * 1024;
const SINGLE_OBJECT = "corpus";

export function privateR2Blobs(bucket: R2Bucket): PortableBlobStore & {
  head(key: string): Promise<{ bytes: number } | null>;
} {
  async function multipart(key: string, body: ReadableStream<Uint8Array>) {
    let upload: R2MultipartUpload | undefined;
    const parts: R2UploadedPart[] = [];
    const buffer = new Uint8Array(MULTIPART_BYTES);
    const reader = body.getReader();
    let used = 0;
    let total = 0;
    async function flush() {
      upload ??= await bucket.createMultipartUpload(key);
      parts.push(
        await upload.uploadPart(parts.length + 1, buffer.slice(0, used)),
      );
      used = 0;
    }
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > CORPUS_FILE_LIMIT) throw new Error("FILE_SIZE_MISMATCH");
        for (let offset = 0; offset < value.byteLength;) {
          const count = Math.min(
            value.byteLength - offset,
            buffer.byteLength - used,
          );
          buffer.set(value.subarray(offset, offset + count), used);
          used += count;
          offset += count;
          if (used === buffer.byteLength) await flush();
        }
      }
      if (upload) {
        if (used) await flush();
        await upload.complete(parts);
      } else await bucket.put(key, buffer.subarray(0, used));
    } catch (error) {
      await upload?.abort().catch(() => undefined);
      throw error;
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  const head = async (key: string) => {
    const object = await bucket.head(key);
    return object ? { bytes: object.size } : null;
  };
  return {
    head,
    async write(key, body, size) {
      if (size === null) return multipart(key, body);
      if (!Number.isSafeInteger(size) || size < 0 || size > CORPUS_FILE_LIMIT)
        throw new Error("FILE_SIZE_MISMATCH");
      const stream = new FixedLengthStream(size);
      const abort = new AbortController();
      const write = body.pipeTo(stream.writable, { signal: abort.signal });
      const store = bucket.put(key, stream.readable);
      try {
        await Promise.all([write, store]);
      } catch (error) {
        abort.abort();
        await Promise.allSettled([write, store]);
        throw error;
      }
    },
    async open(key, range) {
      if (range?.length === 0)
        return (await head(key)) ? new Response(new Uint8Array()).body : null;
      const object = await bucket.get(key, range ? { range } : undefined);
      return object?.body ?? null;
    },
    async remove(key) {
      await bucket.delete(key);
    },
  };
}

function unavailable() {
  return Response.json(
    { error: "Service momentanément indisponible." },
    { status: 503, headers: { "Cache-Control": "private, no-store" } },
  );
}

function closeAfterBody(response: Response, close: () => Promise<void>) {
  const reader = response.body!.getReader();
  let closed: Promise<void> | undefined;
  const finish = () => {
    if (!closed) {
      reader.releaseLock();
      closed = close().catch(() => undefined);
    }
    return closed;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) {
          controller.enqueue(value);
          return;
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      await finish();
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        await finish();
      }
    },
  });
  return new Response(body, response);
}

export class CahierCorpus extends DurableObject<Environment> {
  private localRuntime: Promise<Runtime> | undefined;
  private readonly initializeRemote = cachePortableInitialization();

  private runtime(db: SqlDatabase, initialize?: PortableRuntimeInitialization) {
    if (!this.env.CAHIER_ORIGINALS)
      throw new Error("CAHIER_ORIGINALS_REQUIRED");
    const { adminToken, readerToken } = configuredAccessKeys(this.env);
    if (!adminToken || !readerToken)
      throw new Error("CAHIER_ACCESS_KEYS_REQUIRED");
    const source = hostedCorpusSourceFromEnv(this.env, db);
    return createPortableRuntime(
      {
        db,
        source,
        blobs: privateR2Blobs(this.env.CAHIER_ORIGINALS),
        adminToken,
        readerToken,
        previousNamespace: this.env.CAHIER_PREVIOUS_NAMESPACE,
        previousImportOrigin: this.env.CAHIER_PREVIOUS_IMPORT_ORIGIN,
        linkRoots: this.env.CAHIER_CORPUS_LINK_ROOTS,
        publicOrigin: this.env.PUBLIC_APP_ORIGIN,
        ingestToken: this.env.CAHIER_INGEST_TOKEN,
        storageLimit: this.env.CAHIER_CORPUS_STORAGE_LIMIT,
        wakeJob: () => this.wake(),
      },
      initialize,
    );
  }

  private async withRuntime<T>(
    run: (runtime: Runtime) => Promise<T>,
    keepDownloadConnection = false,
  ) {
    const engine = this.env.CAHIER_DATABASE_ENGINE || "sqlite";
    if (engine === "sqlite") {
      this.localRuntime ??= this.runtime(
        openDurableSqlite(this.ctx.storage),
      ).catch((error: unknown) => {
        this.localRuntime = undefined;
        throw error;
      });
      return run(await this.localRuntime);
    }
    const url = this.env.CAHIER_HYPERDRIVE?.connectionString;
    if (!url || (engine !== "postgres" && engine !== "mariadb"))
      throw new Error("CAHIER_HYPERDRIVE_CONFIGURATION_REQUIRED");
    const db =
      engine === "postgres"
        ? openPostgresDatabase(url)
        : openMariaDbDatabase(url, { textProtocol: true });
    let download = false;
    try {
      const result = await run(await this.runtime(db, this.initializeRemote));
      if (keepDownloadConnection && result instanceof Response && result.body) {
        const response = closeAfterBody(result, () => db.close());
        download = true;
        return response as T;
      }
      return result;
    } finally {
      if (!download) await db.close();
    }
  }

  private async schedule(at: number) {
    const due = Math.max(at, Date.now() + 100);
    const scheduled = await this.ctx.storage.getAlarm();
    if (scheduled === null || scheduled > due)
      await this.ctx.storage.setAlarm(due);
  }

  async wake() {
    await this.schedule(Date.now());
  }

  async alarm() {
    try {
      await this.withRuntime(async (runtime) => {
        if (await runtime.tick()) return this.wake();
        const pending = await runtime.pendingAt();
        if (pending) await this.schedule(Date.parse(pending));
      });
    } catch {
      throw new Error("CAHIER_BACKGROUND_TASK_FAILED");
    }
  }

  async fetch(request: Request) {
    try {
      return await this.withRuntime(
        (runtime) => runtime.fetch(request),
        // Both release a database reservation once their body ends.
        ["/api/corpus/file", "/api/export"].includes(
          new URL(request.url).pathname,
        ),
      );
    } catch {
      return unavailable();
    }
  }
}

export default {
  async fetch(request: Request, env: Environment) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api/") && path !== "/feed.xml")
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "private, no-store" },
      });
    try {
      return await env.CAHIER_ARCHIVE.getByName(SINGLE_OBJECT).fetch(request);
    } catch {
      return unavailable();
    }
  },
  scheduled(
    _event: ScheduledController,
    env: Environment,
    ctx: ExecutionContext,
  ) {
    ctx.waitUntil(env.CAHIER_ARCHIVE.getByName(SINGLE_OBJECT).wake());
  },
};
