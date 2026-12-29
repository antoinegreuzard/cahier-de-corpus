import { randomUUID } from "node:crypto";
import { guardedStream } from "../guarded-stream.ts";
import type { SqlDatabase } from "../portable-db/database.ts";

const leaseMs = 2 * 60_000;
const renewMs = 30_000;
const waitMs = 2 * 60_000;
const waitingLimit = 200;

type Body = ReadableStream<Uint8Array>;
type StreamLimit = {
  bucket: string;
  slots: number;
  message: string;
  retryAfter: number;
  /** Wait for a free slot instead of refusing at once. */
  wait?: boolean;
  /** Cut a client that keeps a shared slot by reading very slowly. */
  paced?: boolean;
  signal?: AbortSignal;
};

export class StreamLimitError extends Error {
  readonly retryAfter: number;

  constructor(message: string, retryAfter: number) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

// Waiting requests take turns, so a process polls the database once per bucket.
const queues = new Map<string, { size: number; last: Promise<void> }>();

/**
 * Limits simultaneous responses across every instance sharing the database.
 * A reservation expires by itself if its instance stops.
 */
export function portableStreams(db: SqlDatabase, clock = () => new Date()) {
  const lease = () => new Date(clock().getTime() + leaseMs).toISOString();

  async function reserve(bucket: string, slots: number) {
    const id = randomUUID();
    return db.transaction(async (tx) => {
      // Only takes the lock. Reading here would fix a snapshot, and recent
      // MariaDB versions then refuse rows released in the meantime.
      await tx.execute(
        "UPDATE cahier_config SET value=value WHERE name='streams'",
      );
      await tx.execute("DELETE FROM cahier_streams WHERE expires_at<=?", [
        clock().toISOString(),
      ]);
      const [row] = await tx.query<{ used: number }>(
        "SELECT COUNT(*) AS used FROM cahier_streams WHERE bucket=?",
        [bucket],
      );
      if (Number(row.used) >= slots) return null;
      await tx.execute(
        "INSERT INTO cahier_streams(id,bucket,expires_at) VALUES (?,?,?)",
        [id, bucket, lease()],
      );
      return id;
    });
  }

  async function release(id: string) {
    // The lease expires on its own if the database is unavailable.
    await db
      .execute("DELETE FROM cahier_streams WHERE id=?", [id])
      .catch(() => undefined);
  }

  async function waitForSlot({ bucket, slots, signal }: StreamLimit) {
    const queue = queues.get(bucket) ?? { size: 0, last: Promise.resolve() };
    if (queue.size >= waitingLimit) return null;
    queues.set(bucket, queue);
    queue.size++;
    const previous = queue.last;
    let endTurn!: () => void;
    queue.last = new Promise((resolve) => {
      endTurn = resolve;
    });
    const deadline = Date.now() + waitMs;
    try {
      await previous;
      for (let pause = 50; ; pause = Math.min(pause * 2, 1000)) {
        if (signal?.aborted || Date.now() >= deadline) return null;
        const id = await reserve(bucket, slots);
        if (id) return id;
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    } finally {
      endTurn();
      if (!--queue.size) queues.delete(bucket);
    }
  }

  function guard(body: Body, id: string, paced: boolean): Body {
    let renewed = Date.now();
    return guardedStream(body, {
      paced,
      finish: () => release(id),
      async check() {
        const now = Date.now();
        if (now - renewed <= renewMs) return;
        const result = await db
          .execute("UPDATE cahier_streams SET expires_at=? WHERE id=?", [
            lease(),
            id,
          ])
          .catch((error) => {
            // The reservation outlives a short outage: a later read tries again.
            if (now - renewed >= leaseMs) throw error;
          });
        if (!result) return;
        if (!result.changes) throw new Error("STREAM_RESERVATION_LOST");
        renewed = now;
      },
    });
  }

  /** Opens a body once a slot is reserved, and frees the slot when it ends. */
  async function limit(
    options: StreamLimit,
    open: () => Promise<Body | null>,
  ): Promise<Body | null> {
    const id = options.wait
      ? await waitForSlot(options)
      : await reserve(options.bucket, options.slots);
    if (!id) throw new StreamLimitError(options.message, options.retryAfter);
    try {
      const body = await open();
      if (body) return guard(body, id, options.paced ?? false);
    } catch (error) {
      await release(id);
      throw error;
    }
    await release(id);
    return null;
  }

  return { limit };
}
