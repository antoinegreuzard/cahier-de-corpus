import { z } from "zod";
import { CORPUS_FILE_LIMIT, safeCorpusPath } from "../corpus.ts";

export type CorpusSourceEntry = {
  id: string;
  path: string;
  revision: string | null;
  modifiedAt: string | null;
  mime: string | null;
  bytes: number | null;
};

export type CorpusSource = {
  kind: "directory" | "google-drive" | "onedrive" | "s3";
  identity: string;
  inventory(): Promise<CorpusSourceEntry[]>;
  open(entry: CorpusSourceEntry): Promise<ReadableStream<Uint8Array>>;
};

export class CorpusSourceError extends Error {
  constructor(code: string) {
    super(code);
  }
}

export function requireSource(
  condition: unknown,
  code: string,
): asserts condition {
  if (!condition) throw new CorpusSourceError(code);
}

export function checkedInventory(entries: CorpusSourceEntry[]) {
  requireSource(entries.length <= 20_000, "CORPUS_SOURCE_TOO_MANY_FILES");
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const entry of entries) {
    const path = entry.path.normalize("NFC");
    requireSource(safeCorpusPath(path), "CORPUS_SOURCE_INVALID_PATH");
    requireSource(
      entry.id && !ids.has(entry.id) && !paths.has(path),
      "CORPUS_SOURCE_DUPLICATE_ID_OR_PATH",
    );
    requireSource(
      entry.bytes === null ||
        (Number.isSafeInteger(entry.bytes) &&
          entry.bytes >= 0 &&
          entry.bytes <= CORPUS_FILE_LIMIT),
      "CORPUS_SOURCE_FILE_TOO_LARGE",
    );
    paths.add(path);
    ids.add(entry.id);
  }
  return entries.sort((first, second) =>
    first.path.localeCompare(second.path, "en"),
  );
}

export function sameSourceEntry(
  first: CorpusSourceEntry,
  second: CorpusSourceEntry,
) {
  return (
    first.id === second.id &&
    first.path === second.path &&
    first.revision === second.revision &&
    first.modifiedAt === second.modifiedAt &&
    first.mime === second.mime &&
    first.bytes === second.bytes
  );
}

export async function* pages<T>(
  read: (cursor?: string) => Promise<{ items: T[]; next?: string }>,
) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    yield* page.items;
    cursor = page.next;
    if (cursor) {
      requireSource(
        seen.size < 20_000 && !seen.has(cursor),
        "CORPUS_SOURCE_INCOMPLETE_INVENTORY",
      );
      seen.add(cursor);
    }
  } while (cursor);
}

export async function sourceRequest(
  fetcher: typeof fetch,
  url: string | URL,
  options: RequestInit = {},
) {
  try {
    return await fetcher(url, {
      ...options,
      redirect: "manual",
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    throw new CorpusSourceError("CORPUS_SOURCE_UNAVAILABLE");
  }
}

export async function requireSourceResponse(response: Response) {
  if (response.ok) return;
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 401 || response.status === 403)
    throw new CorpusSourceError("CORPUS_SOURCE_AUTH_FAILED");
  if (response.status === 429)
    throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
  if (response.status === 404 || response.status === 412)
    throw new CorpusSourceError("CORPUS_SOURCE_CHANGED");
  throw new CorpusSourceError("CORPUS_SOURCE_UNAVAILABLE");
}

export async function sourceJson<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  await requireSourceResponse(response);
  const result = await response
    .json()
    .then((raw) => schema.safeParse(raw))
    .catch(() => undefined);
  requireSource(result?.success, "CORPUS_SOURCE_INVALID_RESPONSE");
  return result.data;
}

export async function sourceBody(response: Response) {
  await requireSourceResponse(response);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new CorpusSourceError("CORPUS_SOURCE_INVALID_RESPONSE");
  }
  return response.body;
}

export const accessTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
});

export function cachedAccessToken(
  refresh: () => Promise<z.infer<typeof accessTokenSchema>>,
) {
  let current: { token: string; validUntil: number } | undefined;
  let pending: Promise<string> | undefined;
  return () => {
    if (current && Date.now() < current.validUntil)
      return Promise.resolve(current.token);
    pending ??= refresh()
      .then(({ access_token, expires_in }) => {
        current = {
          token: access_token,
          validUntil: Date.now() + Math.max(0, expires_in - 60) * 1000,
        };
        return current.token;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
