import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

test("async Durable Object SQLite transactions keep writes atomic across awaits", async (t) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
import { DurableObject } from "cloudflare:workers";
import { openDurableSqlite } from "./server/portable-db/durable.ts";

export class SqlFixture extends DurableObject {
  async fetch() {
    const database = openDurableSqlite(this.ctx.storage);
    await database.execute("CREATE TABLE fixture (id INTEGER PRIMARY KEY, payload BLOB)");
    let during, failed;
    try {
      await database.transaction(async (transaction) => {
        await transaction.execute("INSERT INTO fixture VALUES (?, ?)", [1, null]);
        during = (await transaction.query("SELECT id FROM fixture")).length;
        throw new Error("rollback fixture");
      });
    } catch (error) {
      failed = error.message;
    }
    const afterRollback = (await database.query("SELECT id FROM fixture")).length;
    await database.transaction(async (transaction) => {
      await transaction.execute("INSERT INTO fixture VALUES (?, ?)", [2, new Uint8Array([1, 200, 3]).subarray(1, 2)]);
      await transaction.execute("INSERT INTO fixture VALUES (?, ?)", [3, null]);
    });
    const rows = await database.query("SELECT id, payload FROM fixture ORDER BY id");
    return Response.json({ during, failed, afterRollback, ids: rows.map((row) => row.id), payload: [...new Uint8Array(rows[0].payload)] });
  }
}
export default { fetch(request, env) { return env.SQL.getByName("fixture").fetch(request); } };
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
    external: ["cloudflare:workers"],
  });
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: "2026-10-24",
      durableObjects: { SQL: { className: "SqlFixture", useSQLite: true } },
      cf: false,
    }),
  );
  t.after(() => runtime.dispose());
  const response = await runtime.dispatchFetch("https://fixture.test/");
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), {
    during: 1,
    failed: "rollback fixture",
    afterRollback: 0,
    ids: [2, 3],
    payload: [200],
  });
});
