import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../server/store.ts";
import { createCorpus, CorpusError, sha } from "../../server/corpus.ts";
import { TransferError } from "../../server/library-transfer.ts";
import { librarySyncStatus } from "../../server/sync-status.ts";
import { transferFailure } from "../../server/transfer-failure.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

test("Work status reports validated receipts and unfinished transfers independently of the local folder connector", (t) => {
  const store = openStore();
  t.after(() => store.close());
  assert.deepEqual(librarySyncStatus(store), {
    method: "manual",
    lastCompletedAt: null,
    active: null,
    lastAttempt: null,
  });
  assert.equal(librarySyncStatus(store, undefined, true).method, "folder");
  store.setSetting("libraryLastSync", "2026-10-24T16:16:44.127Z");
  assert.equal(librarySyncStatus(store).method, "manual");
  assert.equal(librarySyncStatus(store, undefined, false, true).method, "work");
  const corpus = createCorpus(store);
  const f = {
    libraryId: "libfile_a",
    path: "audit.md",
    transportId: "file_a",
    revision: null,
    bytes: 1,
    modifiedAt: "2026-10-25T06:00:00Z",
    mime: null,
  };
  const m = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files: [f],
  };
  const id = corpus.begin(m).run.id;
  assert.deepEqual(librarySyncStatus(store, corpus).active, {
    runId: id,
    total: 1,
    received: 0,
  });
  corpus.received(id, f.libraryId, f, sha("a"));
  const at = "2026-10-25T06:52:51.749Z";
  corpus.commit(id, m, new Date(at));
  assert.deepEqual(librarySyncStatus(store, corpus, false, true), {
    method: "work",
    lastCompletedAt: at,
    active: null,
    lastAttempt: null,
  });
  const failure = {
    at: "2026-10-25T08:15:01.811Z",
    operation: "begin",
    outcome: "failed",
    code: "CORPUS_CPU_LIMIT_REACHED",
  };
  store.setSetting("corpusLastAttempt", JSON.stringify(failure));
  assert.equal(librarySyncStatus(store, corpus).lastCompletedAt, at);
  assert.deepEqual(librarySyncStatus(store, corpus).lastAttempt, failure);
});

test("RPC failures distinguish actual runtime limits without exposing URLs or credentials", () => {
  assert.equal(
    transferFailure(
      new Error("Durable Object exceeded its CPU time limit and was reset."),
    ),
    "CORPUS_CPU_LIMIT_REACHED",
  );
  assert.equal(
    transferFailure(
      new Error("Exceeded allowed rows written in Durable Objects free tier."),
    ),
    "CORPUS_DAILY_WRITE_LIMIT",
  );
  assert.equal(
    transferFailure(
      new Error("Exceeded allowed rows read in Durable Objects free tier."),
    ),
    "CORPUS_DAILY_READ_LIMIT",
  );
  assert.equal(
    transferFailure(new CorpusError("CORPUS_INCOMPLETE")),
    "CORPUS_INCOMPLETE",
  );
  assert.equal(
    transferFailure(new Error("database or disk is full: SQLITE_FULL")),
    "CORPUS_STORAGE_BUDGET_REACHED",
  );
  assert.equal(
    transferFailure(new TransferError("INVALID_FILE_URL")),
    "INVALID_FILE_URL",
  );
  assert.equal(
    transferFailure(new Error("https://private.test/?secret=hidden")),
    "TRANSFER_UNAVAILABLE",
  );
  assert.equal(
    transferFailure("unknown", "CORPUS_TRANSFER_UNAVAILABLE"),
    "CORPUS_TRANSFER_UNAVAILABLE",
  );
});
