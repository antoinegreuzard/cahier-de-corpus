import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const probe = `
import { DurableObject } from "cloudflare:workers";
import { createCorpus } from "./server/corpus.ts";
import { createStore } from "./server/archive.ts";
import { createCorpusR2Budget } from "./server/corpus-r2-budget.ts";
import { createCorpusR2Blobs } from "./worker/corpus-r2.ts";
import { durableDatabase } from "./worker/storage.ts";

export class R2Probe extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const db = durableDatabase(ctx.storage);
    createCorpus(createStore(db));
    const clock = () => this.now ?? Date.UTC(2026, 11, 12);
    this.budget = createCorpusR2Budget(db, { bytes: 32, classA: 5, classB: 20 }, clock);
    this.blobs = createCorpusR2Blobs(db, env.BUCKET, this.budget, { clock });
  }
  async fetch(request) {
    const params = new URL(request.url).searchParams;
    const key = params.get("key");
    try {
      if (params.get("cleanup")) {
        this.now = Date.UTC(2026, 11, 12) + Number(params.get("cleanup"));
        return Response.json({ cleaned: await this.blobs.cleanup(), next: this.blobs.nextCleanup() });
      }
      if (params.has("verify")) return Response.json({ valid: await this.blobs.verify(key) });
      if (request.method === "PUT") {
        await this.blobs.put(key, request.body, Number(params.get("bytes")), () => {
          if (params.has("reject")) throw new Error("metadata transaction rejected");
        });
        return Response.json({ stored: true });
      }
      const range = params.has("offset")
        ? { offset: Number(params.get("offset")), length: Number(params.get("length")) }
        : undefined;
      const original = await this.blobs.get(key, range);
      return original ? new Response(original.body) : new Response(null, { status: 404 });
    } catch (error) {
      return Response.json({ error: error.message }, { status: 409 });
    }
  }
}
export default { fetch(request, env) {
  return env.PROBE.get(env.PROBE.idFromName("r2")).fetch(request);
}};
`;

const hash = (value) =>
  "sha256/" + createHash("sha256").update(value).digest("hex");

test("private R2 adapter verifies bytes, deduplicates, reads ranges and only cleans unattached objects after restart", async (t) => {
  const { outputFiles } = await build({
    stdin: {
      contents: probe,
      resolveDir: process.cwd(),
      sourcefile: "r2-test.js",
    },
    bundle: true,
    format: "esm",
    write: false,
    platform: "node",
    external: ["cloudflare:workers"],
  });
  const directory = await mkdtemp(join(tmpdir(), "cahier-r2-test-"));
  const options = convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-10-24",
    compatibilityFlags: ["nodejs_compat"],
    r2Buckets: ["BUCKET"],
    durableObjects: { PROBE: { className: "R2Probe", useSQLite: true } },
    cf: false,
  });
  options.resourcePersistencePath = directory;
  options.telemetry = { enabled: false };
  let mf = new Miniflare(options);
  t.after(async () => {
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const call = (key, params = {}, body) =>
    mf.dispatchFetch(
      "http://localhost/?" + new URLSearchParams({ key, ...params }),
      body === undefined ? undefined : { method: "PUT", body },
    );
  const objects = async () =>
    (await (await mf.getR2Bucket("BUCKET")).list()).objects;
  const original = "piece-source";
  const key = hash(original);
  const fixture = { bytes: original.length };
  assert.deepEqual(await (await call(key, fixture, original)).json(), {
    stored: true,
  });
  assert.deepEqual(await (await call(key, fixture, original)).json(), {
    stored: true,
  });
  assert.equal((await objects()).length, 1);
  assert.equal(
    await (await call(key, { offset: 2, length: 4 })).text(),
    original.slice(2, 6),
  );
  assert.equal(
    await (await call(key, { offset: original.length, length: 0 })).text(),
    "",
  );
  assert.deepEqual(await (await call(key, { verify: "" })).json(), {
    valid: true,
  });
  assert.deepEqual(
    await (await call(key, fixture, "X".repeat(original.length))).json(),
    { error: "FILE_INTEGRITY_CHECK_FAILED" },
  );

  const abandoned = "abandon";
  const abandonedKey = hash(abandoned);
  assert.deepEqual(
    await (
      await call(
        abandonedKey,
        { bytes: abandoned.length, reject: "" },
        abandoned,
      )
    ).json(),
    { error: "metadata transaction rejected" },
  );
  assert.equal((await call(abandonedKey)).status, 404);
  assert.equal((await objects()).length, 2);

  const corrupted = "données";
  const lostKey = hash(corrupted);
  assert.deepEqual(
    await (
      await call(lostKey, { bytes: Buffer.byteLength(corrupted) }, "invalid!")
    ).json(),
    { error: "FILE_INTEGRITY_CHECK_FAILED" },
  );
  assert.equal((await objects()).length, 2);
  assert.deepEqual(
    await (await call(hash("overflow"), { bytes: 24 }, "x".repeat(24))).json(),
    { error: "CORPUS_R2_STORAGE_BUDGET_REACHED" },
  );

  await mf.dispose();
  mf = new Miniflare(options);
  assert.equal(await (await call(key)).text(), original);
  assert.equal((await (await call(key, { cleanup: 1 })).json()).cleaned, 1);
  assert.equal((await objects()).length, 1);
  assert.deepEqual(await (await call(key, { cleanup: 900_001 })).json(), {
    cleaned: 1,
    next: null,
  });
  assert.equal((await objects()).length, 1);
  assert.equal((await call(abandonedKey)).status, 404);
  assert.equal(await (await call(key)).text(), original);

  assert.deepEqual(await (await call(hash(""), { bytes: 0 }, "")).json(), {
    stored: true,
  });
  const empty = await call(hash(""));
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), "");
});
