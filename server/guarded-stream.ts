import type { ServerResponse } from "node:http";

const idleMs = 15_000;
// Large parts would hide the progress of a slow client for longer than that.
const partBytes = 32 * 1024;
const paceGraceMs = 2 * 60_000;
// Slowest sustained rate accepted, so large originals outlive the grace period.
const paceBytesPerMs = 64;

type Body = ReadableStream<Uint8Array>;

/** Sends a body at the pace of its reader. Settles once it ends or stops. */
export type SendBody = (res: ServerResponse, body: Body) => Promise<void>;

/**
 * Passes a body through and calls `finish` once, when it ends, fails, is
 * cancelled or makes no progress. `paced` also cuts a client reading too slowly.
 */
export function guardedStream(
  body: Body,
  {
    paced = false,
    check,
    finish,
  }: {
    paced?: boolean;
    /** Runs before each read. An error stops the stream. */
    check?: () => Promise<void>;
    finish: () => Promise<void> | void;
  },
): Body {
  const reader = body.getReader();
  const started = Date.now();
  let sent = 0;
  let rest: Uint8Array = new Uint8Array();
  let stalled = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let finished: Promise<void> | undefined;
  const end = () => {
    clearTimeout(idle);
    return (finished ??= Promise.resolve(finish()));
  };
  const stop = () => {
    void reader.cancel().catch(() => undefined);
    return end();
  };
  const progress = (controller: ReadableStreamDefaultController) => {
    clearTimeout(idle);
    if (finished) return;
    idle = setTimeout(() => {
      stalled = true;
      controller.error(new Error("STREAM_STALLED"));
      void stop();
    }, idleMs);
  };
  return new ReadableStream<Uint8Array>({
    start: progress,
    async pull(controller) {
      try {
        progress(controller);
        if (paced && Date.now() - started > paceGraceMs + sent / paceBytesPerMs)
          throw new Error("STREAM_TOO_SLOW");
        await check?.();
        while (!rest.byteLength) {
          const { done, value } = await reader.read();
          if (stalled || finished) return;
          if (done) {
            await end();
            controller.close();
            return;
          }
          rest = value;
        }
        const part = rest.subarray(0, partBytes);
        rest = rest.subarray(partBytes);
        sent += part.byteLength;
        controller.enqueue(part);
        progress(controller);
      } catch (error) {
        await stop();
        throw error;
      }
    },
    async cancel(reason) {
      await Promise.allSettled([reader.cancel(reason), end()]);
    },
  });
}
