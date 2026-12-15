import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { CORPUS_MANIFEST_LIMIT } from "../server/corpus.ts";
import { directorySource } from "../server/corpus-sources/directory.ts";
import {
  CorpusSourceError,
  requireSource,
  type CorpusSource,
  type CorpusSourceEntry,
} from "../server/corpus-sources/source.ts";

export const collectorPartBytes = 2 * 1024 * 1024;
const identifier = z.string().min(1).max(2048);
const partNumber = z.number().int().nonnegative();
const beginSchema = z.object({
  runId: identifier,
  missing: z.array(
    z.object({ id: identifier, fileId: identifier, nextPart: partNumber }),
  ),
  ready: z.boolean(),
});
const partSchema = z.object({ nextPart: partNumber });
const finishSchema = z.object({
  ready: z.boolean().optional(),
  queued: z.boolean().optional(),
});

function collectorOrigin(raw: string) {
  const url = URL.parse(raw);
  requireSource(
    url &&
      url.origin === raw &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
    "CORPUS_COLLECT_BACKEND_ORIGIN_REQUIRED",
  );
  return url.origin;
}

function encodedInventory(payload: unknown) {
  const data = Buffer.from(JSON.stringify(payload));
  requireSource(
    data.byteLength <= CORPUS_MANIFEST_LIMIT,
    "CORPUS_MANIFEST_TOO_LARGE",
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (data.byteLength < 512 * 1024) return { body: data, headers };
  headers["Content-Encoding"] = "gzip";
  const body = gzipSync(data);
  requireSource(
    body.byteLength <= 4 * 1024 * 1024,
    "CORPUS_MANIFEST_TOO_LARGE",
  );
  return { body, headers };
}

async function* parts(
  stream: ReadableStream<Uint8Array>,
  expectedBytes: number,
) {
  const reader = stream.getReader();
  const buffer = new Uint8Array(collectorPartBytes);
  let total = 0;
  let filled = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      requireSource(total <= expectedBytes, "CORPUS_SOURCE_CHANGED");
      for (let offset = 0; offset < value.byteLength;) {
        const size = Math.min(
          buffer.length - filled,
          value.byteLength - offset,
        );
        buffer.set(value.subarray(offset, offset + size), filled);
        offset += size;
        filled += size;
        if (filled === buffer.length) {
          yield buffer.slice();
          filled = 0;
        }
      }
    }
    requireSource(total === expectedBytes, "CORPUS_SOURCE_CHANGED");
    if (filled) yield buffer.slice(0, filled);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function collectCorpus(options: {
  origin: string;
  token: string;
  source: CorpusSource;
  fetcher?: typeof fetch;
  wait?: (milliseconds: number) => Promise<void>;
}) {
  const { token, source, fetcher = fetch, wait = delay } = options;
  requireSource(token.length >= 32, "CORPUS_COLLECT_TOKEN_REQUIRED");
  const origin = collectorOrigin(options.origin);

  async function send<T>(
    route: "begin" | "part" | "finish",
    schema: z.ZodType<T>,
    request: {
      body: Uint8Array<ArrayBuffer>;
      headers: Record<string, string>;
      query?: URLSearchParams;
    },
  ): Promise<T> {
    const url = new URL(`/api/corpus-ingest/${route}`, origin);
    if (request.query) url.search = request.query.toString();
    for (let attempt = 0; ; attempt++) {
      let response: Response | undefined;
      try {
        response = await fetcher(url, {
          method: route === "part" ? "PUT" : "POST",
          redirect: "manual",
          headers: { ...request.headers, Authorization: `Bearer ${token}` },
          body: request.body,
          signal: AbortSignal.timeout(90_000),
        });
      } catch {
        if (attempt === 3)
          throw new CorpusSourceError("CORPUS_COLLECT_BACKEND_UNAVAILABLE");
      }
      if (response?.ok) {
        const data = await response
          .json()
          .then((raw) => schema.safeParse(raw))
          .catch(() => undefined);
        requireSource(data?.success, "CORPUS_COLLECT_INVALID_RESPONSE");
        return data.data;
      }
      await response?.body?.cancel().catch(() => undefined);
      if (response) {
        const status = response.status;
        const cleaning = status === 409 && response.headers.has("retry-after");
        if (status === 507)
          throw new CorpusSourceError("CORPUS_STORAGE_BUDGET_REACHED");
        if (
          attempt === 3 ||
          !(cleaning || status === 408 || status === 429 || status >= 500)
        )
          throw new CorpusSourceError(
            cleaning
              ? "CORPUS_RETENTION_RETRY_REQUIRED"
              : `CORPUS_COLLECT_HTTP_${status}`,
          );
      }
      const rawRetryAfter = response?.headers.get("retry-after");
      const seconds =
        rawRetryAfter === null || rawRetryAfter === undefined
          ? -1
          : /^\d+$/.test(rawRetryAfter)
            ? Number(rawRetryAfter)
            : (Date.parse(rawRetryAfter) - Date.now()) / 1000;
      await wait(
        seconds >= 0 ? Math.min(seconds * 1000, 30_000) : 500 * 2 ** attempt,
      );
    }
  }

  function inventoryById(files: CorpusSourceEntry[]) {
    const entries = new Map(files.map((entry) => [entry.id, entry]));
    requireSource(
      entries.size === files.length &&
        files.length > 0 &&
        files.every(
          (entry) => Number.isSafeInteger(entry.bytes) && entry.bytes! >= 0,
        ),
      "CORPUS_COLLECT_INVALID_INVENTORY",
    );
    return entries;
  }

  requireSource(
    source.kind === "directory",
    "CORPUS_COLLECT_DIRECTORY_REQUIRED",
  );
  const files = await source.inventory();
  const entries = inventoryById(files);
  const begin = await send("begin", beginSchema, encodedInventory({ files }));
  const uploaded = new Set<string>();
  for (const todo of begin.missing) {
    const entry = entries.get(todo.id);
    requireSource(
      entry?.bytes !== undefined &&
        entry.bytes !== null &&
        !uploaded.has(todo.id) &&
        todo.nextPart <= Math.ceil(entry.bytes / collectorPartBytes),
      "CORPUS_COLLECT_INVALID_RESPONSE",
    );
    uploaded.add(todo.id);
    const expectedParts = Math.ceil(entry.bytes / collectorPartBytes);
    if (todo.nextPart === expectedParts) continue;
    let remotePart = todo.nextPart;
    let index = 0;
    for await (const body of parts(await source.open(entry), entry.bytes)) {
      if (index >= remotePart) {
        const { nextPart } = await send("part", partSchema, {
          body,
          headers: { "Content-Type": "application/octet-stream" },
          query: new URLSearchParams({
            run: begin.runId,
            file: todo.fileId,
            part: String(index),
            sha256: createHash("sha256").update(body).digest("hex"),
          }),
        });
        requireSource(
          nextPart > index && nextPart <= expectedParts,
          "CORPUS_COLLECT_INVALID_RESPONSE",
        );
        remotePart = nextPart;
      }
      index++;
    }
  }
  const after = await source.inventory();
  inventoryById(after);
  requireSource(
    JSON.stringify(files) === JSON.stringify(after),
    "SOURCE_CHANGED_REINVENTORY_REQUIRED",
  );
  return send(
    "finish",
    finishSchema,
    encodedInventory({ runId: begin.runId, files: after }),
  );
}

if (import.meta.main)
  await (async () => {
    const { CAHIER_BACKEND_URL, CAHIER_INGEST_TOKEN, CORPUS_SOURCE_DIR } =
      process.env;
    requireSource(CAHIER_BACKEND_URL, "CORPUS_COLLECT_BACKEND_ORIGIN_REQUIRED");
    requireSource(CAHIER_INGEST_TOKEN, "CORPUS_COLLECT_TOKEN_REQUIRED");
    requireSource(CORPUS_SOURCE_DIR, "CORPUS_COLLECT_DIRECTORY_REQUIRED");
    const result = await collectCorpus({
      origin: CAHIER_BACKEND_URL,
      token: CAHIER_INGEST_TOKEN,
      source: directorySource(CORPUS_SOURCE_DIR),
    });
    console.log(result.ready ? "Lot vérifié." : "Lot reçu pour vérification.");
  })().catch((error: unknown) => {
    console.error(
      error instanceof CorpusSourceError
        ? error.message
        : "Transfert du corpus impossible.",
    );
    process.exitCode = 1;
  });
