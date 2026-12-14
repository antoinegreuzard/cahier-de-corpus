import type { Corpus } from "./corpus.ts";
export interface CorpusBlobs {
  get(
    key: string,
    range?: { offset: number; length: number },
    snapshot?: string,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
}
export interface CorpusAccess {
  reading?: import("./content-index.ts").ContentIndex;
  scheduleReading?: () => Promise<void>;
  corpus: Corpus;
  blobs: CorpusBlobs;
  hasOriginal?: (key: string) => boolean;
  storage?: () => import("../shared/corpus.ts").CorpusStorageStatus;
  r2Status?: () => unknown;
  r2Maintenance?: (action: unknown, runId: unknown) => Promise<unknown>;
  beforePublish?: (runId: string) => Promise<void>;
  removeRootArchives?: () => { at: string; contents: number; bytes: number };
}
export const blobKey = (sha: string) => `sha256/${sha}`;
