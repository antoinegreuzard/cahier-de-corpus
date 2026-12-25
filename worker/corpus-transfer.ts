import {
  CORPUS_MANIFEST_LIMIT,
  type Corpus,
  CorpusError,
  requireCorpus,
} from "../server/corpus.ts";
import { blobKey } from "../server/corpus-blobs.ts";
import { downloadWorkFile } from "../server/work-file.ts";
import { TransferError } from "../server/library-transfer.ts";
import type { WritableCorpusBlobs } from "../server/corpus-storage.ts";
import { transferFailure } from "../server/transfer-failure.ts";

export async function readManifest(url: string) {
  const b = await downloadWorkFile(url, fetch, CORPUS_MANIFEST_LIMIT);
  try {
    return JSON.parse(b.toString("utf8")) as unknown;
  } catch {
    throw new CorpusError("INVALID_CORPUS_MANIFEST");
  }
}
export async function receiveCorpusUpload(
  corpus: Corpus,
  writer: (libraryId: string, key: string) => WritableCorpusBlobs,
  runId: string,
  libraryId: string,
  body: ReadableStream<Uint8Array>,
) {
  const { file, sha256 } = corpus.awaitingUpload(runId, libraryId);
  const key = blobKey(sha256);
  const blobs = writer(libraryId, key);
  blobs.prepare([{ key, bytes: file.bytes }]);
  const release = blobs.hold([key]);
  try {
    let result!: ReturnType<Corpus["received"]>;
    await blobs.put(key, body, file.bytes, () => {
      result = corpus.received(runId, libraryId, file, sha256);
    });
    return result;
  } finally {
    release();
  }
}
export async function receiveCorpusFile(
  corpus: Corpus,
  blobs: WritableCorpusBlobs,
  runId: string,
  libraryId: string,
  url: string,
  after: unknown,
  sha256: string,
) {
  const expected = corpus.expected(runId, libraryId, after);
  requireCorpus(/^[a-f0-9]{64}$/.test(sha256), "INVALID_SHA256");
  // Same URL policy as the bounded ZIP downloader; no cookies, auth or redirects.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new CorpusError("INVALID_FILE_URL");
  }
  requireCorpus(
    parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash &&
      !parsed.port &&
      parsed.hostname.includes(".") &&
      !parsed.hostname.endsWith(".localhost") &&
      !parsed.hostname.startsWith("[") &&
      !/^[\d.]+$/.test(parsed.hostname),
    "INVALID_FILE_URL",
  );
  const key = blobKey(sha256);
  blobs.prepare([{ key, bytes: expected.bytes }]);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  const release = blobs.hold([key]);
  try {
    const response = await fetch(parsed, {
      redirect: "manual",
      signal: controller.signal,
    });
    requireCorpus(
      response.status === 200 && response.body,
      "FILE_DOWNLOAD_FAILED",
    );
    const length = response.headers.get("content-length");
    requireCorpus(
      length === null || Number(length) === expected.bytes,
      "FILE_SIZE_MISMATCH",
    );
    let result!: ReturnType<Corpus["received"]>;
    await blobs.put(key, response.body, expected.bytes, () => {
      result = corpus.received(runId, libraryId, after, sha256);
    });
    return result;
  } catch (error) {
    if (error instanceof CorpusError || error instanceof TransferError)
      throw error;
    throw new CorpusError(transferFailure(error, "FILE_TRANSFER_FAILED"));
  } finally {
    release();
    clearTimeout(timer);
    controller.abort();
  }
}
