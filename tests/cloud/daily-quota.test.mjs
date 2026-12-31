import test from "node:test";
import assert from "node:assert/strict";
import { createCloud, inspectArchive } from "../helpers/cloud.mjs";
import { createUploadTicket } from "../../worker/upload-ticket.ts";

const DAY = 86_400_000;
const REFUSED = "Exceeded allowed rows written in Durable Objects free tier.";

// Workers Free refuses storage once the daily quota is spent. Miniflare has no
// quota: this module refuses the same calls, with the message Cloudflare sends.
const wrapper = `
import worker, { CahierArchive as Archive } from "./index.js";
export default worker;
const quota = { mode: "open", alarms: 0, late: 0 };
const clock = Date.now.bind(Date);
Date.now = () => clock() + quota.late;
const refuse = () => { throw new Error(${JSON.stringify(REFUSED)}); };
export class CahierArchive extends Archive {
  constructor(ctx, env) {
    if (quota.mode === "stopped") refuse();
    const { storage } = ctx, { sql } = storage;
    const exec = sql.exec.bind(sql), setAlarm = storage.setAlarm.bind(storage);
    sql.exec = (query, ...args) => {
      // Miniflare itself records the object name at each start.
      if (quota.mode === "unreadable") refuse();
      if (quota.mode === "open" || /^\\s*SELECT|__miniflare_do_name/i.test(query))
        return exec(query, ...args);
      return storage.transactionSync(() => {
        const cursor = exec(query, ...args), rows = cursor.toArray();
        if (cursor.rowsWritten) refuse();
        return { toArray: () => rows, rowsRead: cursor.rowsRead, rowsWritten: 0 };
      });
    };
    storage.setAlarm = async (time) => {
      if (quota.mode !== "open") refuse();
      quota.alarms++;
      return setAlarm(time);
    };
    super(ctx, env);
  }
  quota(change) { Object.assign(quota, change); }
  async alarms() { return JSON.stringify({ set: quota.alarms, next: await this.ctx.storage.getAlarm() }); }
  async clearAlarm() { await this.ctx.storage.deleteAlarm(); }
  restart() { this.ctx.abort("restart"); }
}`;

async function open(t) {
  const { mf, admin, reader } = createCloud({
    wrapper,
    oauth: {
      CAHIER_BACKEND_URL: "https://worker.example.test",
      CAHIER_CORPUS_FOLDER_ID: "a".repeat(32),
    },
  });
  t.after(() => mf.dispose());
  const namespace = await mf.getDurableObjectNamespace("ARCHIVE");
  // A restarted object breaks its stubs: take a new one for each call.
  const call = (method, ...args) =>
    namespace.getByName("cahier-de-corpus")[method](...args);
  const session = () =>
    mf.dispatchFetch("http://localhost/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: reader }),
    });
  const signIn = async () => {
    const login = await session();
    assert.equal(login.status, 200);
    return login.headers.get("set-cookie").split(";")[0];
  };
  const cookie = await signIn();
  return {
    mf,
    keys: { CAHIER_ADMIN_TOKEN: admin, CAHIER_VIEWER_TOKEN: reader },
    session,
    signIn,
    call,
    alarms: async () => JSON.parse(await call("alarms")),
    overview: () =>
      mf.dispatchFetch("http://localhost/api/overview", {
        headers: { cookie },
      }),
    restart: () => assert.rejects(call("restart"), /restart/),
  };
}

test("A spent daily write quota leaves the archive readable after a restart, even with a publication due", async (t) => {
  const { mf, call, alarms, overview, restart } = await open(t);
  const storage = await inspectArchive(mf);
  await storage.exec(
    "UPDATE settings SET value='2026-01-01' WHERE key='lastDailyDate'",
  );
  await call("clearAlarm");
  await call("quota", { mode: "read-only" });
  await restart();

  const response = await overview();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).documents, 0);
  assert.equal(
    (
      await storage.exec("SELECT value FROM settings WHERE key='lastDailyDate'")
    )[0].value,
    "2026-01-01",
  );

  // The scheduled task and the alarm must not fail either.
  assert.equal(await call("publishDue"), null);
  assert.equal((await alarms()).next, null);
});

for (const source of ["page", "connector"])
  test(`An alarm refused by the quota is set again by the first ${source} request after the reset`, async (t) => {
    const { signIn, call, alarms, overview, restart } = await open(t);
    await call("clearAlarm");
    await call("quota", { mode: "read-only" });
    await restart();
    assert.equal((await overview()).status, 200);
    assert.equal((await alarms()).next, null);

    // Before the reset, reading does not try again.
    await call("quota", { mode: "open" });
    assert.equal((await overview()).status, 200);
    assert.equal((await alarms()).next, null);

    // The first session has expired by then.
    await call("quota", { late: DAY + 2000 });
    if (source === "page") await signIn();
    else await call("connectionUserId");
    assert.ok((await alarms()).next > Date.now());
  });

test("An upload interrupted by the quota does not prevent the next start", async (t) => {
  const { mf, call, overview, restart } = await open(t);
  const storage = await inspectArchive(mf);
  const uploads = async () =>
    (await storage.exec("SELECT id FROM corpus_blob_uploads")).length;
  await storage.exec("INSERT INTO corpus_blob_uploads VALUES ('fixture',8)");
  await call("quota", { mode: "read-only" });
  await restart();
  assert.equal((await overview()).status, 200);
  assert.equal(await uploads(), 1);

  await call("quota", { mode: "open" });
  await restart();
  assert.equal((await overview()).status, 200);
  assert.equal(await uploads(), 0);
});

test("An unchanged deadline does not write the alarm again", async (t) => {
  const { call, alarms, overview, restart } = await open(t);
  await call("publishDue");
  const before = await alarms();
  assert.ok(before.next > Date.now());
  await call("publishDue");
  await restart();
  assert.equal((await overview()).status, 200);
  assert.deepEqual(await alarms(), before);
});

async function refusal(response) {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const wait = Number(response.headers.get("retry-after"));
  assert.ok(wait > 0 && wait <= DAY / 1000 + 1);
  const { error } = await response.json();
  assert.match(error, /quota journalier/i);
  assert.ok(!error.includes("free tier"));
}

test("A running archive names the quota when it must refuse a request", async (t) => {
  const { session, call, overview } = await open(t);
  await call("quota", { mode: "read-only" });
  assert.equal((await overview()).status, 200);
  await refusal(await session());
  await call("quota", { mode: "unreadable" });
  await refusal(await overview());
});

test("An archive Cloudflare refuses to start answers 503 with the time of the reset", async (t) => {
  const { mf, keys, call, overview, restart } = await open(t);
  await call("quota", { mode: "stopped" });
  await restart();

  const upload = mf.dispatchFetch(
    "http://localhost/api/connect/upload/libfile_fixture",
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${createUploadTicket(keys, "fixture", "run").token}`,
      },
      body: "fixture",
    },
  );
  await refusal(await overview());
  await refusal(await upload);
});
