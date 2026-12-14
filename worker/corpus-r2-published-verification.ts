import type { Store } from "../server/archive.ts";
import { blobKey, type CorpusBlobs } from "../server/corpus-blobs.ts";
import { requireCorpus } from "../server/corpus.ts";

type Original = {
  sha256: string;
  bytes: number | null;
  maxBytes: number | null;
  bytesDeclared: number;
  entries: number;
  r2Bytes: number | null;
};

type Checkpoint = {
  runId: string;
  after: string;
  checked: number;
  complete: boolean;
};

const checkpointKey = "corpusR2PublishedVerification";
const pageSize = 64;
const downloadConcurrency = 4;

async function checkDownload(blobs: Pick<CorpusBlobs, "get">, item: Original) {
  const { bytes, maxBytes, bytesDeclared, entries, r2Bytes, sha256 } = item;
  requireCorpus(
    bytes !== null &&
      Number.isSafeInteger(bytes) &&
      bytes >= 0 &&
      bytes === maxBytes &&
      bytes === r2Bytes &&
      bytesDeclared === entries,
    "CORPUS_R2_PUBLISHED_INCOMPLETE",
  );
  // The committed object already passed a complete SHA-256 reread. Probe
  // delivery and the recorded size without downloading every original again.
  const length = Math.min(bytes, 1);
  const remote = await blobs.get(blobKey(sha256), { offset: 0, length });
  requireCorpus(remote, "CORPUS_R2_READ_FAILED");
  const reader = remote.body.getReader();
  try {
    requireCorpus(remote.size === length, "CORPUS_R2_READ_FAILED");
    let received = 0;
    for (
      let chunk = await reader.read();
      !chunk.done;
      chunk = await reader.read()
    ) {
      received += chunk.value.byteLength;
      requireCorpus(received <= length, "CORPUS_R2_READ_FAILED");
    }
    requireCorpus(received === length, "CORPUS_R2_READ_FAILED");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createCorpusR2PublishedVerification(
  store: Store,
  blobs: Pick<CorpusBlobs, "get">,
) {
  const next = store.db.prepare<Original>(
    `SELECT e.sha256, min(json_extract(e.metadata,'$.bytes')) bytes,
            max(json_extract(e.metadata,'$.bytes')) maxBytes,
            count(json_extract(e.metadata,'$.bytes')) bytesDeclared,
            count(*) entries, max(r.bytes) r2Bytes
     FROM corpus_entries e
     LEFT JOIN corpus_pruned_content p ON p.sha256=e.sha256
     LEFT JOIN corpus_r2_objects r ON r.key='sha256/'||e.sha256
     WHERE e.run_id=? AND e.sha256 IS NOT NULL AND e.sha256>?
       AND p.sha256 IS NULL AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')
     GROUP BY e.sha256 ORDER BY e.sha256 LIMIT ?`,
  );

  function checkpoint(runId: string): Checkpoint {
    const raw = store.getSetting(checkpointKey);
    const saved = raw ? (JSON.parse(raw) as Checkpoint) : null;
    return saved?.runId === runId
      ? saved
      : { runId, after: "", checked: 0, complete: false };
  }

  const requireCurrentRelease = (runId: string) =>
    requireCorpus(
      store.getSetting("corpusPublished") === runId,
      "CORPUS_R2_PUBLISHED_CHANGED",
    );

  function status(runId: string) {
    const { checked, complete } = checkpoint(runId);
    return { checked, complete };
  }

  async function verify(runId: string) {
    requireCurrentRelease(runId);
    const saved = checkpoint(runId);
    if (saved.complete) return status(runId);
    const rows = next.all(runId, saved.after, pageSize + 1);
    const originals = rows.slice(0, pageSize);
    for (
      let index = 0;
      index < originals.length;
      index += downloadConcurrency
    ) {
      const results = await Promise.allSettled(
        originals
          .slice(index, index + downloadConcurrency)
          .map((item) => checkDownload(blobs, item)),
      );
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      requireCurrentRelease(runId);
    }
    const checked = saved.checked + originals.length;
    requireCorpus(checked > 0, "CORPUS_R2_PUBLISHED_INCOMPLETE");
    const complete = rows.length <= pageSize;
    requireCurrentRelease(runId);
    store.setSetting(
      checkpointKey,
      JSON.stringify({
        runId,
        after: originals.at(-1)?.sha256 ?? saved.after,
        checked,
        complete,
      } satisfies Checkpoint),
    );
    return { checked, complete };
  }

  return { status, verify };
}
