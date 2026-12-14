import type { Store } from "./archive.ts";
import type { Corpus } from "./corpus.ts";
import type { LibrarySync, SyncAttempt } from "../shared/types.ts";

export function librarySyncStatus(
  store: Store,
  corpus?: Corpus,
  folder = false,
): LibrarySync {
  const state = corpus?.connection();
  const lastCompletedAt =
    state?.lastCompletedAt || store.getSetting("libraryLastSync");
  const raw = store.getSetting("corpusLastAttempt");
  return {
    method:
      corpus || (!folder && lastCompletedAt)
        ? "work"
        : folder
          ? "folder"
          : "manual",
    lastCompletedAt,
    active: state?.active || null,
    lastAttempt: raw ? (JSON.parse(raw) as SyncAttempt) : null,
  };
}
