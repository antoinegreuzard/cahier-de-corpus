import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { CorpusSource } from "../corpus-sources/index.ts";
import { openPortableDatabase } from "../portable-db/index.ts";
import { openLocalSqlite } from "../portable-db/sqlite.ts";
import type { PortableBlobStore } from "./blobs.ts";
import { createPortableRuntime } from "./runtime.ts";

export function privateFileBlobs(directory: string): PortableBlobStore {
  const path = (key: string) => {
    if (!/^(?:originals|collector|notes)\/[a-f0-9-]{32,64}$/.test(key))
      throw new Error("INVALID_STORAGE_KEY");
    return join(directory, key);
  };
  return {
    async write(key, body, size) {
      const location = path(key);
      await mkdir(dirname(location), { recursive: true, mode: 0o700 });
      const staging = `${location}.${randomUUID()}.tmp`;
      try {
        await pipeline(
          Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>),
          createWriteStream(staging, { mode: 0o600, flags: "wx" }),
        );
        if (size !== null && (await stat(staging)).size !== size)
          throw new Error("FILE_SIZE_MISMATCH");
        await rename(staging, location);
      } finally {
        await rm(staging, { force: true });
      }
    },
    async open(key, range) {
      const location = path(key);
      const info = await stat(location).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        },
      );
      if (!info) return null;
      if (range && range.length === 0)
        return new Response(new Uint8Array()).body;
      return Readable.toWeb(
        createReadStream(
          location,
          range
            ? { start: range.offset, end: range.offset + range.length - 1 }
            : undefined,
        ),
      ) as unknown as ReadableStream<Uint8Array>;
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
  };
}

export async function startPortableNode(options: {
  engine: "sqlite" | "postgres" | "mariadb";
  dataDir: string;
  source: CorpusSource;
  adminToken: string;
  readerToken: string;
  publicDemo?: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const {
    engine,
    dataDir,
    source,
    adminToken,
    readerToken,
    publicDemo,
    env = process.env,
  } = options;
  const port = Number(env.PORT || 3000);
  const publicOrigin = env.PUBLIC_APP_ORIGIN || `http://127.0.0.1:${port}`;
  const db =
    engine === "sqlite"
      ? openLocalSqlite(join(dataDir, "cahier.sqlite"))
      : openPortableDatabase({
          driver: engine,
          url: env.CAHIER_DATABASE_URL || "",
        });
  const blobs = privateFileBlobs(join(dataDir, "originaux"));
  let stopping = false;
  let running: Promise<void> | null = null;
  const runtime = await createPortableRuntime({
    db,
    blobs,
    source,
    adminToken,
    readerToken,
    publicDemo,
    publicOrigin,
    previousNamespace: env.CAHIER_PREVIOUS_NAMESPACE,
    previousImportOrigin: env.CAHIER_PREVIOUS_IMPORT_ORIGIN,
    linkRoots: env.CAHIER_CORPUS_LINK_ROOTS,
    storageLimit: env.CAHIER_CORPUS_STORAGE_LIMIT,
    wakeJob: async () => tick(),
  }).catch(async (error: unknown) => {
    await db.close();
    throw error;
  });
  function tick() {
    if (stopping || running) return;
    running = (async () => {
      while (!stopping && (await runtime.tick())) {
        /* Process the next durable step. */
      }
    })()
      .catch(() => {
        console.error("CAHIER_BACKGROUND_TASK_FAILED");
      })
      .finally(() => {
        running = null;
      });
  }
  const server = createServer(async (request, response) => {
    try {
      const path = request.url || "/";
      if (!path.startsWith("/") || path.startsWith("//")) {
        response.writeHead(400).end();
        return;
      }
      const target = new URL(path, publicOrigin);
      if (target.origin !== publicOrigin) {
        response.writeHead(400).end();
        return;
      }
      const headers = new Headers();
      for (let index = 0; index < request.rawHeaders.length; index += 2)
        headers.append(
          request.rawHeaders[index],
          request.rawHeaders[index + 1],
        );
      const isRead = request.method === "GET" || request.method === "HEAD";
      const disconnected = new AbortController();
      response.once("close", () => disconnected.abort());
      const init: RequestInit & { duplex?: "half" } = {
        method: request.method,
        headers,
        signal: disconnected.signal,
        ...(isRead
          ? {}
          : {
              body: Readable.toWeb(
                request,
              ) as unknown as ReadableStream<Uint8Array>,
              duplex: "half",
            }),
      };
      const result = await runtime.fetch(new Request(target, init));
      for (const [name, value] of result.headers)
        if (name !== "set-cookie") response.setHeader(name, value);
      const cookies = result.headers.getSetCookie();
      if (cookies.length) response.setHeader("Set-Cookie", cookies);
      response.statusCode = result.status;
      if (result.body && request.method !== "HEAD")
        await pipeline(
          Readable.fromWeb(
            result.body as unknown as NodeReadableStream<Uint8Array>,
          ),
          response,
        );
      else response.end();
    } catch {
      if (response.headersSent) response.destroy();
      else
        response.writeHead(500, { "Cache-Control": "private, no-store" }).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, env.HOST || "127.0.0.1", resolve);
  });
  const timer = setInterval(tick, 2000);
  tick();
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await running;
    await db.close();
  }
  return { server, stop };
}
