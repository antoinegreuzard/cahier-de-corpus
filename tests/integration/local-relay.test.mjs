import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import { Writable } from "node:stream";
import test from "node:test";
import {
  createLocalRelay,
  localRelayTarget,
} from "../../scripts/local-relay.ts";

const secret = randomBytes(32).toString("hex");
const loopback = "http://127.0.0.1";

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `${loopback}:${server.address().port}`;
}

test("the local relay requires origin-form request targets for HTTP and upgrades", () => {
  assert.equal(localRelayTarget("/api/health?ready=true"), "backend");
  assert.equal(localRelayTarget("/auth/key"), "frontend");
  for (const target of ["", "api/health", "/auth/key#fragment"])
    assert.equal(localRelayTarget(target), undefined);

  const relay = createLocalRelay({
    frontend: loopback,
    backend: loopback,
    secret,
  });
  const request = { url: "api/health" };
  let status;
  let ended = false;
  relay.emit("request", request, {
    writeHead(code) {
      status = code;
      return this;
    },
    end() {
      ended = true;
    },
  });
  assert.equal(status, 400);
  assert.equal(ended, true);

  let upgradeResponse;
  const socket = new Writable({
    write(bytes, _encoding, done) {
      upgradeResponse = bytes.toString();
      done();
    },
  });
  relay.emit("upgrade", request, socket, Buffer.alloc(0));
  assert.match(upgradeResponse, /^HTTP\/1\.1 400 Bad Request\r\n/);
});

test("canceling a download through the local relay closes the upstream response", async (t) => {
  let upstreamResponse;
  const backend = await listen(
    t,
    createServer((_request, response) => {
      upstreamResponse = response;
      response.write("First part of the export\n");
    }),
  );
  const relay = await listen(
    t,
    createLocalRelay({ frontend: backend, backend, secret }),
  );

  const response = await fetch(`${relay}/api/export`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  const closed = once(upstreamResponse, "close", {
    signal: AbortSignal.timeout(2000),
  });
  await reader.cancel();
  await closed;
  assert.equal(upstreamResponse.writableFinished, false);
});

// Envoie des octets exacts : fetch refuse les requêtes ambiguës testées ici.
async function exchange(origin, lines, body = "") {
  const socket = connect(Number(new URL(origin).port), "127.0.0.1");
  socket.setTimeout(5000, () => socket.destroy(new Error("Relais muet.")));
  const chunks = [];
  socket.on("data", (chunk) => chunks.push(chunk));
  socket.write(`${lines.join("\r\n")}\r\nHost: cahier.test\r\n\r\n${body}`);
  await once(socket, "close");
  return Buffer.concat(chunks).toString();
}

const chunked = (value) =>
  `${Buffer.byteLength(value).toString(16)}\r\n${value}\r\n0\r\n\r\n`;

async function recordingRelay(t) {
  const received = [];
  const origin = await listen(
    t,
    createServer(async (request, response) => {
      const parts = [];
      for await (const part of request) parts.push(part);
      received.push({
        method: request.method,
        url: request.url,
        cookie: request.headers.cookie,
        body: Buffer.concat(parts).toString(),
      });
      response.setHeader("x-received", request.url);
      response.end();
    }),
  );
  const relay = await listen(
    t,
    createLocalRelay({ frontend: origin, backend: origin, secret }),
  );
  return { relay, received };
}

const hidden = "POST /api/hidden HTTP/1.1\r\nHost: cahier.test\r\nX-Ignore: ";
const framings = [
  ["chunked", ["Transfer-Encoding: chunked"], chunked(hidden)],
  ["length", [`Content-Length: ${hidden.length}`], hidden],
  [
    "length named by Connection",
    [
      `Content-Length: ${hidden.length}`,
      "Connection: close, content-length, host, cookie",
    ],
    hidden,
  ],
];

for (const path of ["/api/health", "/documents"])
  for (const [name, headers, body] of framings)
    test(`the local relay keeps a ${name} body inside its own request on ${path}`, async (t) => {
      const { relay, received } = await recordingRelay(t);
      const methods = ["GET", "HEAD", "OPTIONS", "DELETE", "POST"];
      for (const method of methods) {
        received.length = 0;
        const answer = await exchange(
          relay,
          [
            `${method} ${path} HTTP/1.1`,
            "Cookie: visitor=1",
            ...(headers.some((header) => header.startsWith("Connection:"))
              ? headers
              : [...headers, "Connection: close"]),
          ],
          body,
        );
        assert.match(answer, /^HTTP\/1\.1 200 /, method);
        // La requête suivante est celle d'une autre personne.
        const next = await fetch(`${relay}/api/next`, {
          headers: { cookie: "administrator=1" },
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(next.headers.get("x-received"), "/api/next", method);
        assert.deepEqual(
          received,
          [
            { method, url: path, cookie: "visitor=1", body: hidden },
            {
              method: "GET",
              url: "/api/next",
              cookie: "administrator=1",
              body: "",
            },
          ],
          method,
        );
      }
    });

test("the local relay refuses transfer codings it cannot relay", async (t) => {
  const { relay, received } = await recordingRelay(t);
  const answer = await exchange(
    relay,
    [
      "POST /api/health HTTP/1.1",
      "Transfer-Encoding: gzip, chunked",
      "Connection: close",
    ],
    chunked("x"),
  );
  assert.match(answer, /^HTTP\/1\.1 501 /);
  assert.deepEqual(received, []);
});

test("an upgrade cannot open an unchecked tunnel to the backend", async (t) => {
  const { relay, received } = await recordingRelay(t);
  for (const protocol of ["websocket", "h2c"]) {
    received.length = 0;
    const socket = connect(Number(new URL(relay).port), "127.0.0.1");
    socket.setTimeout(5000, () => socket.destroy(new Error("Relais muet.")));
    socket.write(
      `GET /api/health HTTP/1.1\r\nHost: cahier.test\r\nConnection: Upgrade\r\nUpgrade: ${protocol}\r\n\r\n`,
    );
    const [first] = await once(socket, "data");
    assert.match(first.toString(), /^HTTP\/1\.1 200 /, protocol);
    // Le relais refuse cette cible absolue ; un tunnel la laisserait passer.
    socket.write(
      "GET http://cahier.test/api/hidden HTTP/1.1\r\nHost: cahier.test\r\n\r\n",
    );
    const [second] = await once(socket, "data");
    socket.destroy();
    assert.match(second.toString(), /^HTTP\/1\.1 400 /, protocol);
    assert.deepEqual(
      received.map(({ url }) => url),
      ["/api/health"],
      protocol,
    );
  }
});
