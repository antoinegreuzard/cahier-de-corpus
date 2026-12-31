import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { vercelBlobStore } from "../../deploy/vercel/blob-store.ts";
import {
  corpusWake,
  dailyCorpusTimes,
  startDailyCorpus,
} from "../../deploy/vercel/corpus-cron.ts";
import {
  hostedSourceFixtures,
  resetHostedSourceFixture,
} from "../helpers/portable-source-fixtures.mjs";

const bytes = (value) => new TextEncoder().encode(value);
const read = (stream) => new Response(stream).text();
const fixtures = [
  ["postgres", "postgres", process.env.CAHIER_TEST_VERCEL_POSTGRES_URL],
  ["mariadb", "mariadb", process.env.CAHIER_TEST_VERCEL_MARIADB_URL],
  ["libSQL", "sqlite", process.env.CAHIER_TEST_VERCEL_LIBSQL_URL],
];

async function nativeServer(t, { cli, cwd, env }) {
  const data = await mkdtemp(join(tmpdir(), "cahier-vercel-workflow-"));
  const server = spawn(
    process.execPath,
    [cli, "start", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd,
      env: { ...env, WORKFLOW_LOCAL_DATA_DIR: data },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill("SIGTERM");
      await exited;
    }
    await rm(data, { recursive: true, force: true });
  });
  let output = "";
  server.stdout.on("data", (part) => (output += part.toString()));
  server.stderr.on("data", (part) => (output += part.toString()));
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(output);
    const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin && /Ready in/.test(output)) return origin;
    await wait(100);
  }
  assert.fail(output || "Le serveur Vercel local ne répond pas.");
}

async function verifyPrivateSessions(api, front, admin, reader) {
  const anonymous = await fetch(`${api}/api/access`);
  assert.equal((await anonymous.json()).allowed, false);

  for (const [role, path, token] of [
    ["reader", "/api/session", reader],
    ["admin", "/api/admin/session", admin],
  ]) {
    const login = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: front },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200);
    const issued = login.headers.get("set-cookie");
    assert.match(issued, /^cahier_session=[a-f0-9]{64};/);
    assert.match(issued, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
    const Cookie = issued.split(";", 1)[0];
    const access = await fetch(`${api}/api/access`, { headers: { Cookie } });
    assert.equal(access.headers.get("cache-control"), "private, no-store");
    assert.equal((await access.json()).role, role);
    const protectedStatus = await fetch(`${api}/api/admin/status`, {
      headers: { Cookie },
    });
    assert.equal(protectedStatus.status, role === "admin" ? 200 : 401);
    const logout = await fetch(`${api}/api/session`, {
      method: "DELETE",
      headers: { Origin: front, Cookie },
    });
    assert.equal(logout.status, 200);
    const revoked = await fetch(`${api}/api/access`, { headers: { Cookie } });
    assert.equal((await revoked.json()).allowed, false);
  }
}

test("Vercel Blob requests private storage, uses a fixed pathname and ranges without buffering originals", async () => {
  let upload;
  let download;
  let deletion;
  let ranged = false;
  let stopped = false;
  const store = vercelBlobStore("test-token", {
    put(path, body, options) {
      upload = { path, body, options };
    },
    get(path, options) {
      download = { path, options };
      const chunks = (ranged ? ["c", "de"] : ["ab", "cde", "unused"]).map(
        bytes,
      );
      const stream = new ReadableStream({
        pull(controller) {
          if (chunks.length) controller.enqueue(chunks.shift());
          else controller.close();
        },
        cancel() {
          stopped = true;
        },
      });
      return {
        stream,
        headers: new Headers(ranged ? { "Content-Range": "bytes 2-4/10" } : {}),
      };
    },
    del(path, options) {
      deletion = { path, options };
    },
  });
  const key = "originals/abc";
  const body = new Response("archive").body;
  await store.write(key, body, 33 * 1024 * 1024);
  assert.equal(upload.body, body);
  assert.equal(upload.path, "cahier/originals/abc");
  assert.equal(upload.options.access, "private");
  assert.equal(upload.options.addRandomSuffix, false);
  assert.equal(upload.options.multipart, true);
  assert.equal(
    await read(await store.open(key, { offset: 2, length: 3 })),
    "cde",
  );
  assert.equal(download.options.token, "test-token");
  assert.equal(download.options.useCache, false);
  assert.equal(download.options.headers.Range, "bytes=2-4");
  assert.equal(stopped, true);
  ranged = true;
  assert.equal(
    await read(await store.open(key, { offset: 2, length: 3 })),
    "cde",
  );
  await store.remove(key);
  assert.deepEqual(deletion, {
    path: "cahier/originals/abc",
    options: { token: "test-token" },
  });
  await assert.rejects(() => store.open("../other"), /VERCEL_BLOB_INVALID_KEY/);
});

test("Vercel Cron authenticates first and schedules distinct Paris reception and publication", async () => {
  const summer = new Date("2026-03-29T16:50:00Z");
  const winter = new Date("2026-10-25T16:50:00Z");
  assert.deepEqual(dailyCorpusTimes(summer), [
    "2026-03-29T17:30:00.000Z",
    "2026-03-29T18:00:00.000Z",
  ]);
  assert.deepEqual(dailyCorpusTimes(winter), [
    "2026-10-25T18:30:00.000Z",
    "2026-10-25T19:00:00.000Z",
  ]);
  // A deadline further than a day belongs to the following workflows.
  assert.equal(corpusWake(null, summer), null);
  for (const [hours, kept] of [
    [-1, true],
    [23, true],
    [25, false],
  ]) {
    const at = new Date(summer.getTime() + hours * 3_600_000).toISOString();
    assert.equal(corpusWake(at, summer), kept ? at : null);
  }
  const expected = "cron-test-secret";
  const requests = [];
  const start = async (at) => requests.push(at);
  const url = "https://api.example.test/api/internal/corpus-cron";
  for (const secret of [undefined, "wrong"]) {
    const request = new Request(url, {
      headers: { authorization: `Bearer ${secret}` },
    });
    const rejected = await startDailyCorpus(request, expected, start, summer);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.get("cache-control"), "private, no-store");
  }
  assert.deepEqual(requests, []);
  const request = new Request(url, {
    headers: { authorization: `Bearer ${expected}` },
  });
  const response = await startDailyCorpus(request, expected, start, summer);
  assert.equal(response.status, 202);
  assert.deepEqual(requests, dailyCorpusTimes(summer));
});

test(
  "the native Vercel project compiles and dispatches through the Workflow local runtime",
  { timeout: 120_000 },
  async (t) => {
    const cwd = fileURLToPath(new URL("../../deploy/vercel", import.meta.url));
    const cli = fileURLToPath(
      new URL("../../node_modules/next/dist/bin/next", import.meta.url),
    );
    const secret = "test-cron-secret";
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            !/^(?:AWS_|VERCEL|WORKFLOW_|CORPUS_|CAHIER_)|^PORT$|TOKEN|SECRET|PASSWORD|CREDENTIALS|DATABASE_URL/.test(
              key,
            ),
        ),
      ),
      NEXT_TELEMETRY_DISABLED: "1",
      WORKFLOW_TARGET_WORLD: "local",
      CRON_SECRET: secret,
      CAHIER_ADMIN_TOKEN: "",
    };
    const built = spawnSync(process.execPath, [cli, "build", "--webpack"], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 90_000,
    });
    assert.ifError(built.error);
    assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
    assert.match(built.stdout, /\/\.well-known\/workflow\/v1\/flow/);
    const origin = await nativeServer(t, { cli, cwd, env });

    const unavailable = await fetch(`${origin}/api/health`);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("cache-control"), "private, no-store");
    const cron = `${origin}/api/internal/corpus-cron`;
    assert.equal((await fetch(cron)).status, 401);
    const accepted = await fetch(cron, {
      headers: { authorization: `Bearer ${secret}` },
    });
    assert.equal(accepted.status, 202);

    for (const [label, engine, url] of fixtures) {
      await t.test(
        `hosted sources and private sessions on real local ${label}`,
        { skip: !url },
        async (sqlTest) => {
          assert.ok(
            ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname),
            "La recette native exige une base SQL locale dédiée.",
          );
          const front = "https://cahier-vercel-fixture.example.test";
          const admin = "native-vercel-admin-fixture-".padEnd(32, "a");
          const reader = "native-vercel-reader-fixture-".padEnd(32, "b");
          const database = {
            driver: engine === "sqlite" ? "libsql" : engine,
            url,
            authToken:
              engine === "sqlite"
                ? process.env.CAHIER_TEST_VERCEL_LIBSQL_AUTH_TOKEN ||
                  "local-test-token"
                : undefined,
          };
          for (const [source, sourceEnv] of hostedSourceFixtures) {
            await sqlTest.test(source, async (sourceTest) => {
              const api = await nativeServer(sourceTest, {
                cli,
                cwd,
                env: {
                  ...env,
                  ...sourceEnv,
                  PUBLIC_APP_ORIGIN: front,
                  ...(source === "directory"
                    ? { CAHIER_ADMIN_TOKEN: admin, CAHIER_VIEWER_TOKEN: reader }
                    : {
                        CAHIER_ADMIN_TOKEN: admin,
                        CAHIER_VIEWER_TOKEN: reader,
                      }),
                  CORPUS_SOURCE: source,
                  CAHIER_INGEST_TOKEN: "native-vercel-ingest-fixture-".padEnd(
                    32,
                    "c",
                  ),
                  BLOB_READ_WRITE_TOKEN:
                    "synthetic-token-for-no-blob-operations",
                  CAHIER_DATABASE_ENGINE: engine,
                  CAHIER_DATABASE_URL: url,
                  ...(database.authToken
                    ? { CAHIER_DATABASE_AUTH_TOKEN: database.authToken }
                    : {}),
                },
              });
              const health = await fetch(`${api}/api/health`);
              assert.equal(health.status, 200);
              assert.deepEqual(await health.json(), { ok: true });
              const sync = `${api}/api/admin/corpus-sync`;
              const denied = await fetch(sync);
              assert.equal(denied.status, 401);
              assert.equal(
                denied.headers.get("cache-control"),
                "private, no-store",
              );
              const headers = { authorization: `Bearer ${admin}` };
              const protectedStatus = await fetch(`${api}/api/admin/status`, {
                headers,
              });
              assert.equal(protectedStatus.status, 200);
              const directory = source === "directory";
              assert.equal(
                (await protectedStatus.json()).corpusSyncAvailable,
                !directory,
              );
              const selected = await fetch(sync, { headers });
              if (directory) {
                assert.equal(selected.status, 404);
                assert.equal(
                  (await selected.json()).error,
                  "CORPUS_COLLECTOR_REQUIRED",
                );
                await verifyPrivateSessions(api, front, admin, reader);
              } else {
                assert.equal(selected.status, 200);
                assert.deepEqual(await selected.json(), { source, job: null });
              }
            });
            await resetHostedSourceFixture(database);
          }
        },
      );
    }
  },
);
