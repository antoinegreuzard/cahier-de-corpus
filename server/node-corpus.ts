import { join } from "node:path";
import { corpusLinkRoots } from "../shared/corpus.ts";
import type { Store } from "./archive.ts";
import { contentIndex } from "./content-index.ts";
import { createCorpus } from "./corpus.ts";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { configuredCorpusLimits } from "./corpus-limits.ts";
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
  env: NodeJS.ProcessEnv = process.env,
) {
  const { storage, index } = configuredCorpusLimits(env);
  const sourceId = sourceIdentity(source);
  bindCorpusSource(store, sourceId);
  const corpus = createCorpus(
    store,
    { sourceId },
    {
      linkRoots: corpusLinkRoots(env.CAHIER_CORPUS_LINK_ROOTS),
    },
  );
  const pageSize = store.db
    .prepare<{ page_size: number }>("PRAGMA page_size")
    .get()!.page_size;
  const pages = store.db.prepare<{ page_count: number }>("PRAGMA page_count");
  const free = store.db.prepare<{ freelist_count: number }>(
    "PRAGMA freelist_count",
  );
  const databaseBytes = () =>
    (pages.get()!.page_count - free.get()!.freelist_count) * pageSize;
  const retention = createCorpusRetention(store, databaseBytes, storage, {
    background: true,
    databaseReserved: () => blobs.databaseReserved(),
  });
  const blobs = createCorpusBlobs(
    store.db,
    storage.files,
    databaseBytes,
    retention.makeRoom,
    retention.wake,
    storage.database,
  );
  const access: CorpusAccess = {
    corpus,
    blobs,
    storage: () => retention.status(blobs.pinned()),
    scheduleReading: async () => {
      indexAt = 0;
    },
  };
  const reading = contentIndex(store, access, databaseBytes, {
    limits: index,
    databaseLimit: storage.database,
  });
  access.reading = reading;
  if (!store.getSetting("readingIndex")) reading.configure(true);
  let indexAt = 0;
  const sync = await createCorpusSync({
    source,
    store,
    corpus,
    blobs,
    staging: join(dataDirectory, "corpus-staging"),
    stagingLimit: storage.files,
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
