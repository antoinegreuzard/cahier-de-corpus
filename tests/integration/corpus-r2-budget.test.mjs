import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CORPUS_R2_MAX_LIMITS,
  createCorpusR2Budget,
} from "../../server/corpus-r2-budget.ts";
import { openStore } from "../../server/store.ts";

const limits = { bytes: 100, classA: 5, classB: 10 };

test("R2 requires finite configured caps below the account allowances", (t) => {
  const { db, close } = openStore();
  t.after(close);
  for (const invalid of [
    { bytes: 10_000_000_000 },
    { classA: 1_000_000 },
    { classB: 10_000_000 },
    { bytes: Infinity },
    { bytes: 0 },
    { classA: 1.5 },
    { alertPercent: 100 },
  ]) {
    assert.throws(
      () => createCorpusR2Budget(db, { ...limits, ...invalid }),
      /CORPUS_R2_INVALID_BUDGET/,
    );
  }
  const budget = createCorpusR2Budget(db, {
    ...CORPUS_R2_MAX_LIMITS,
    alertPercent: 90,
  });
  assert.equal(budget.status().limits.alertPercent, 90);
  assert.throws(() => budget.prepare(-1), /CORPUS_R2_INVALID_SIZE/);
  assert.throws(() => budget.reserve("invalid", -1), /CORPUS_R2_INVALID_SIZE/);
});

test("R2 reservations include multipart and committed bytes and survive connection changes", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cahier-r2-budget-"));
  const path = join(directory, "cahier.sqlite");
  const first = openStore(path);
  const second = openStore(path);
  t.after(() => {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const budget = createCorpusR2Budget(first.db, limits);
  budget.prepare(80);
  first.db.transaction(() => budget.reserve("upload-one", 80));
  assert.equal(budget.status().reservedBytes, 80);
  assert.equal(budget.status().alerts.bytes, true);

  const concurrent = createCorpusR2Budget(second.db, limits);
  assert.throws(
    () => concurrent.reserve("upload-one", 1),
    /CORPUS_R2_ALLOCATION_CONFLICT/,
  );
  assert.throws(
    () => concurrent.prepare(21),
    /CORPUS_R2_STORAGE_BUDGET_REACHED/,
  );
  assert.throws(
    () => concurrent.reserve("upload-two", 21),
    /CORPUS_R2_STORAGE_BUDGET_REACHED/,
  );
  assert.throws(
    () => concurrent.commit("absent"),
    /CORPUS_R2_ALLOCATION_NOT_FOUND/,
  );
  concurrent.reserve("upload-two", 20);
  assert.equal(budget.status().freeBytes, 0);

  assert.throws(
    () =>
      first.db.transaction(() => {
        budget.commit("upload-one");
        throw new Error("attachment rollback");
      }),
    /attachment rollback/,
  );
  assert.equal(concurrent.status().reservedBytes, 100);
  budget.commit("upload-one");
  budget.commit("upload-one");
  assert.equal(concurrent.status().storedBytes, 80);
  assert.equal(concurrent.status().reservedBytes, 20);

  concurrent.release("upload-two");
  concurrent.release("upload-two");
  assert.equal(budget.status().freeBytes, 20);
  budget.release("upload-one");
  assert.equal(concurrent.status().freeBytes, 100);
});

test("R2 counts both classes before every attempt and keeps a rolling billing window", (t) => {
  const { db, close } = openStore();
  t.after(close);
  let time = Date.parse("2026-12-31T23:59:59Z");
  const clock = () => time;
  const budget = createCorpusR2Budget(db, limits, clock);
  budget.charge("A", 4);
  assert.equal(budget.status().alerts.classA, true);
  assert.equal(budget.status().alerts.classB, false);

  time += 1000;
  const restarted = createCorpusR2Budget(db, limits, clock);
  restarted.charge("A");
  restarted.charge("B", 10);
  assert.equal(restarted.status().alerts.classB, true);
  assert.throws(() => budget.charge("A"), /CORPUS_R2_CLASS_A_LIMIT_REACHED/);
  assert.throws(() => budget.charge("B"), /CORPUS_R2_CLASS_B_LIMIT_REACHED/);
  assert.throws(() => budget.charge("A", 0), /CORPUS_R2_CLASS_A_LIMIT_REACHED/);
  assert.deepEqual(restarted.status().operations, {
    from: "2026-12-01",
    classA: 5,
    classB: 10,
  });

  time = Date.parse("2027-01-31T23:59:59Z");
  assert.throws(() => restarted.charge("A"), /CORPUS_R2_CLASS_A_LIMIT_REACHED/);
  time += 1000;
  restarted.charge("A", 4);
  assert.throws(() => restarted.charge("B"), /CORPUS_R2_CLASS_B_LIMIT_REACHED/);
  time += 24 * 60 * 60 * 1000;
  restarted.charge("B");
  assert.deepEqual(budget.status().operations, {
    from: "2027-01-02",
    classA: 4,
    classB: 1,
  });
});
