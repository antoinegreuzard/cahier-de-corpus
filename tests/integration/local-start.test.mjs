import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { availableLoopbackPort } from "../../scripts/local-relay.ts";

const start = fileURLToPath(new URL("../../scripts/start.ts", import.meta.url));

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await setTimeout(50);
  }
  assert.fail("Local startup did not reach the expected stage");
}

test("the public relay waits for Next before reporting a healthy API", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "cahier-local-start-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const backend = join(directory, "server");
  const frontend = join(directory, "node_modules/next/dist/bin");
  await Promise.all([mkdir(backend), mkdir(frontend, { recursive: true })]);
  await Promise.all([
    writeFile(
      join(backend, "index.ts"),
      `const { createServer } = require("node:http");
require("node:fs").writeFileSync("origin", process.env.PUBLIC_APP_ORIGIN);
createServer((_request, response) => response.end("healthy"))
  .listen(Number(process.env.PORT), "127.0.0.1");
`,
    ),
    writeFile(
      join(frontend, "next"),
      `const { createServer } = require("node:http");
const { existsSync, writeFileSync } = require("node:fs");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((request, response) => {
  if (request.url === "/favicon.svg") writeFileSync("frontend-probed", "");
  response.statusCode = existsSync("frontend-ready") ? 200 : 503;
  response.end();
}).listen(port, "127.0.0.1");
`,
    ),
  ]);
  const port = await availableLoopbackPort();
  const apiPort = await availableLoopbackPort();
  const supervisor = spawn(process.execPath, [start, "--production"], {
    cwd: directory,
    env: {
      PORT: String(port),
      API_PORT: String(apiPort),
      // The default of deploy/compose.env with CAHIER_HOST_PORT=80.
      PUBLIC_APP_ORIGIN: "http://127.0.0.1:80",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const exited = once(supervisor, "exit");
  t.after(async () => {
    supervisor.kill("SIGTERM");
    await exited;
  });

  async function publicHealth() {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      await response.text();
      return response.status;
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
    }
  }

  const probed = join(directory, "frontend-probed");
  await waitFor(
    async () => existsSync(probed) || (await publicHealth()) === 200,
  );
  assert.equal(await publicHealth(), undefined);
  assert.ok(existsSync(probed));
  assert.equal(
    await readFile(join(directory, "origin"), "utf8"),
    "http://127.0.0.1",
  );

  await writeFile(join(directory, "frontend-ready"), "");
  await waitFor(async () => (await publicHealth()) === 200);
});
