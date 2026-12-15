import { join } from "node:path";
import type { Store } from "./archive.ts";
import { contentIndex } from "./content-index.ts";
import { createCorpus } from "./corpus.ts";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { createCorpusRetention } from "./corpus-retention.ts";
import type { CorpusSource } from "./corpus-sources/index.ts";
import { createCorpusBlobs } from "./corpus-storage.ts";
import {
  bindCorpusSource,
  createCorpusSync,
  sourceIdentity,
} from "./source-sync.ts";

export async function nodeCorpus(
  store: Store,
  source: CorpusSource,
  dataDirectory: string,
) {
  const sourceId = sourceIdentity(source);
  bindCorpusSource(store, sourceId);
  const corpus = createCorpus(store, { sourceId });
  const pageSize = store.db
    .prepare<{ page_size: number }>("PRAGMA page_size")
    .get()!.page_size;
  const pages = store.db.prepare<{ page_count: number }>("PRAGMA page_count");
  const free = store.db.prepare<{ freelist_count: number }>(
    "PRAGMA freelist_count",
  );
  const databaseBytes = () =>
    (pages.get()!.page_count - free.get()!.freelist_count) * pageSize;
  const retention = createCorpusRetention(store, databaseBytes, undefined, {
    background: true,
    databaseReserved: () => blobs.databaseReserved(),
  });
  const blobs = createCorpusBlobs(
    store.db,
    undefined,
    databaseBytes,
    retention.makeRoom,
    retention.wake,
  );
  const access: CorpusAccess = {
    corpus,
    blobs,
    storage: () => retention.status(blobs.pinned()),
    scheduleReading: async () => {
      indexAt = 0;
    },
  };
  const reading = contentIndex(store, access, databaseBytes);
  access.reading = reading;
  if (!store.getSetting("readingIndex")) reading.configure(true);
  let indexAt = 0;
  const sync = await createCorpusSync({
    source,
    store,
    corpus,
    blobs,
    staging: join(dataDirectory, "corpus-staging"),
    anticipate: retention.anticipate,
    cleanupRetryAt: () => retention.status(blobs.pinned()).cleanup.retryAt,
  });
  retention.wake();
  return {
    access,
    sync,
    async tick(now = new Date()) {
      sync.tick(now);
      if (corpus.publishDue(now)) indexAt = 0;
      const cleanup = retention.next();
      if (cleanup !== null && cleanup <= now.getTime()) {
        retention.step(blobs.pinned(), now.getTime());
        return;
      }
      const stepAt = reading.next();
      if (
        now.getTime() >= indexAt &&
        stepAt !== null &&
        (reading.status().paused !== "daily-budget" || now.getTime() >= stepAt)
      ) {
        indexAt = now.getTime() + 60_000;
        await reading.step(now);
      }
    },
  };
}
