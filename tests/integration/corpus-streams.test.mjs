import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { Writable } from "node:stream";
import { randomBytes } from "node:crypto";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { createCorpus, sha } from "../../server/corpus.ts";
import { createCorpusBlobs } from "../../server/corpus-storage.ts";
import { blobKey } from "../../server/corpus-blobs.ts";
import { pipeCorpusBody } from "../../server/corpus-reader.ts";
import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";

async function setup(t, count, bytes) {
  const store = openStore(),
    corpus = createCorpus(store, DEMO_CORPUS_FOLDER_ID),
    blobs = createCorpusBlobs(store.db);
  const files = Array.from({ length: count }, (_, i) => ({
    libraryId: "libfile_stream" + i,
    transportId: "file_stream_" + i,
    path: `Sources/image${i}.png`,
    bytes,
    revision: "1",
    modifiedAt: null,
    mime: null,
  }));
  const manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  const { run } = corpus.begin(manifest);
  for (const file of files) {
    const body = randomBytes(bytes);
    await blobs.put(blobKey(sha(body)), new Response(body).body, bytes, () =>
      corpus.received(run.id, file.libraryId, file, sha(body)),
    );
  }
  corpus.commit(run.id, manifest);
  corpus.publishNow(run.id);
  const viewerToken = randomBytes(32).toString("hex");
  const server = createApp({
    store,
    token: randomBytes(32).toString("hex"),
    viewerToken,
    corpusAccess: { corpus, blobs },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const { port } = server.address();
  const login = await fetch(`http://127.0.0.1:${port}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: viewerToken }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  // A paused socket stands for a reader whose connection has stalled.
  const open = (i) => {
    const socket = net.connect(port, "127.0.0.1");
    const state = { socket, status: "", received: 0 };
    socket.on("error", () => {});
    socket.on("data", (data) => {
      state.status ||= data.toString("latin1").slice(9, 12);
      state.received += data.length;
    });
    socket.write(
      `GET /api/corpus/file?path=Sources%2Fimage${i}.png&mode=view HTTP/1.1\r\nHost: test\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`,
    );
    return state;
  };
  return { blobs, open };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check());
};

test("a page with more images than stream slots loads them all, holding at most six pins", async (t) => {
  const bytes = 8 * 1024 * 1024;
  const { blobs, open } = await setup(t, 9, bytes);
  const requests = Array.from({ length: 9 }, (_, i) => open(i));
  for (const { socket } of requests) socket.pause();
  await until(() => blobs.pinned().size === 6);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(blobs.pinned().size, 6);
  // A waiting request that disconnects must not consume the next free slot.
  const closed = requests.map(({ socket }) => once(socket, "close"));
  requests[8].socket.destroy();
  for (const { socket } of requests.slice(0, 8)) socket.resume();
  await Promise.all(closed);
  for (const { status, received } of requests.slice(0, 8)) {
    assert.equal(status, "200");
    assert.ok(received > bytes);
  }
  await until(() => blobs.pinned().size === 0);
});

test("a stalled download is cut and unpinned", async (t) => {
  // Larger than the socket buffers, so the paused client really blocks it.
  const bytes = 80 * 1024 * 1024;
  const { blobs, open } = await setup(t, 1, bytes);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const download = open(0);
  download.socket.pause();
  while (!blobs.pinned().size) await tick();
  while (blobs.pinned().size) {
    t.mock.timers.tick(15_000);
    await tick();
  }
  const closed = once(download.socket, "close");
  download.socket.resume();
  await closed;
  assert.ok(download.received < bytes);
});

test("a slow download outlives two minutes, within a limit set by its size", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Sends one byte every ten seconds and returns how long the stream lasted.
  const run = async (bytes, chunks) => {
    let source;
    const body = new ReadableStream({
      start(controller) {
        source = controller;
      },
    });
    let received = 0;
    const sink = new Writable({
      write(chunk, _encoding, done) {
        received += chunk.length;
        done();
      },
    });
    let settled = false;
    const result = pipeCorpusBody(
      body,
      bytes,
      sink,
      new AbortController().signal,
    ).then(
      () => (settled = "complete"),
      () => (settled = "cut"),
    );
    let seconds = 0;
    for (let sent = 0; sent < chunks && !settled; sent++) {
      source.enqueue(new Uint8Array(1));
      while (received <= sent && !settled) await tick();
      t.mock.timers.tick(10_000);
      seconds += 10;
      for (let i = 0; i < 20; i++) await tick();
    }
    if (!settled) source.close();
    await result;
    return { settled, seconds };
  };
  const megabytes = 1024 * 1024;
  assert.deepEqual(await run(30 * megabytes, 40), {
    settled: "complete",
    seconds: 400,
  });
  assert.deepEqual(await run(megabytes, 40), { settled: "cut", seconds: 140 });
});
