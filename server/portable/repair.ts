import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import { lockedSetting, setSetting, setting } from "./schema.ts";

const delayMs = 10 * 60 * 1000;
// The last pass comes two weeks after the first one.
const passes = 12;
// Items share one search, but a tick stays short.
const batchMs = 5_000;
type Progress = {
  after: string;
  until: string;
  pass: number;
  skipped: boolean;
};

/**
 * Corrects once, in short batches, what an earlier version stored. An item
 * that cannot be read waits for a later pass and delays none of the others.
 */
export function backgroundRepair<Item extends { key: string }, Value>(
  db: SqlDatabase,
  {
    name,
    done,
    needed,
    next,
    prepare,
    stage,
    apply,
  }: {
    /** Setting that holds the progress, then `done`. */
    name: string;
    done: string;
    needed: () => Promise<boolean>;
    /** The next items, in the order of their keys. */
    next: (after: string) => Promise<Item[]>;
    prepare: (item: Item) => Promise<Value>;
    /**
     * Writes ahead of the transaction, in short statements that may run again,
     * what would make it too long.
     */
    stage?: (item: Item, value: Value) => Promise<void>;
    /** Receives null when the item could not be read in this pass. */
    apply: (tx: SqlExecutor, item: Item, value: Value | null) => Promise<void>;
  },
) {
  async function initialize() {
    if (!(await setting(db, name)) && !(await needed()))
      await setSetting(db, name, done);
  }

  async function pendingAt(now: Date) {
    const saved = await setting(db, name);
    if (saved === done) return null;
    return (
      (saved && (JSON.parse(saved) as Progress).until) || now.toISOString()
    );
  }

  /** Handles one batch and returns whether another may follow at once. */
  async function step(now: Date) {
    let saved = await setting(db, name);
    if (saved === done) return false;
    let progress: Progress = saved
      ? (JSON.parse(saved) as Progress)
      : { after: "", until: "", pass: 0, skipped: false };
    if (progress.until > now.toISOString()) return false;
    const until = new Date(
      now.getTime() + delayMs * 2 ** progress.pass,
    ).toISOString();
    try {
      const items = await next(progress.after);
      if (!items.length) {
        await setSetting(
          db,
          name,
          progress.skipped
            ? JSON.stringify({
                after: "",
                until,
                pass: progress.pass + 1,
                skipped: false,
              } satisfies Progress)
            : done,
        );
        return false;
      }
      const deadline = Date.now() + batchMs;
      for (const item of items) {
        let value: Value | null = null;
        try {
          value = await prepare(item);
        } catch {
          console.error("STORED_TEXT_REPAIR_FAILED");
        }
        if (value !== null) await stage?.(item, value);
        const skipped = value === null && progress.pass < passes - 1;
        const following: Progress = {
          ...progress,
          after: item.key,
          until: "",
          skipped: progress.skipped || skipped,
        };
        const serialized = JSON.stringify(following);
        const current = await db.transaction(async (tx) => {
          if ((await lockedSetting(tx, name)) !== saved) return false;
          await apply(tx, item, value);
          await setSetting(tx, name, serialized);
          return true;
        });
        // Another instance is handling these items.
        if (!current) return true;
        saved = serialized;
        progress = following;
        if (Date.now() >= deadline) break;
      }
      return true;
    } catch {
      console.error("STORED_TEXT_REPAIR_FAILED");
      await setSetting(
        db,
        name,
        JSON.stringify({
          ...progress,
          until: new Date(now.getTime() + delayMs).toISOString(),
        }),
      );
      return false;
    }
  }

  return { initialize, pendingAt, step };
}
