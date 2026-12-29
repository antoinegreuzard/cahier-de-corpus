import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import net from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cloudReading } from "../helpers/cloud-reading.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
// Larger than the socket buffers, so a paused client really blocks the stream.
const large = randomBytes(3.5 * 1024 * 1024).toString("hex");

test("the Worker sends exports and originals at the client's pace, within its limits", async (t) => {
  const { mf, admin, reader, publish } = await cloudReading([
    { path: "original.bin", body: large },
  ]);
  t.after(() => mf.dispose());
  await publish();
  const base = await mf.ready;
  const call = async (path, body, headers) => {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
    return response;
  };
  const access = { authorization: `Bearer ${admin}` };
  for (const sourceKey of ["a.txt", "b.txt"]) {
    const document = { sourceKey, filename: sourceKey, content: large };
    await call("/api/admin/import", { documents: [document] }, access);
  }
  await call("/api/admin/publish", {}, access);
  const session = await call("/api/session", { token: reader });
  const cookie = session.headers.get("set-cookie").split(";")[0];
  const get = (path, method = "GET") =>
    fetch(new URL(path, base), { method, headers: { cookie } });
  // Receives the headers, then stops reading.
  const paused = async (path) => {
    const socket = net.connect(base.port, base.hostname);
    socket.on("error", () => {});
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: localhost\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`,
    );
    const [data] = await once(socket, "data");
    socket.pause();
    assert.match(data.toString("latin1"), /^HTTP\/1\.1 200 /);
    return socket;
  };
  const until = async (check) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      await delay(50);
    }
    assert.fail("La place n’a pas été libérée.");
  };
  const status = async (path) => {
    const response = await get(path);
    await response.body.cancel();
    return response.status;
  };

  const blocked = await paused("/api/export");
  await delay(300);
  assert.equal(await status("/api/export"), 429);
  blocked.destroy();
  await until(async () => (await status("/api/export")) === 200);
  let archive;
  await until(async () => {
    archive = await get("/api/export");
    if (archive.status === 200) return true;
    await archive.body.cancel();
  });
  assert.equal(archive.headers.get("x-cahier-body"), null);
  assert.match(archive.headers.get("content-disposition"), /archives\.json/);
  assert.match(archive.headers.get("cache-control"), /no-store/);
  const { documents } = await archive.json();
  assert.deepEqual(
    documents.map((row) => sha(Buffer.from(row.dataBase64, "base64"))),
    [sha(large), sha(large)],
  );

  const original = "/api/corpus/file?path=original.bin&mode=download";
  const held = await Promise.all(
    Array.from({ length: 6 }, () => paused(original)),
  );
  let served = false;
  const waiting = get(original).then((response) => {
    served = true;
    return response;
  });
  await delay(500);
  assert.equal(served, false);
  held[0].destroy();
  const next = await waiting;
  assert.equal(next.status, 200);
  assert.equal(next.headers.get("x-cahier-body"), null);
  assert.equal(sha(Buffer.from(await next.arrayBuffer())), sha(large));
  for (const socket of held) socket.destroy();
  const head = await get(original, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("x-cahier-body"), null);
  assert.equal(await status(original), 200);
});
