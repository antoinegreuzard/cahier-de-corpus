import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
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
