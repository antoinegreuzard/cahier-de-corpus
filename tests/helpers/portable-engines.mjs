import { randomBytes } from "node:crypto";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";

export const engines = [
  ["sqlite", null],
  ["postgres", process.env.CAHIER_TEST_RUNTIME_POSTGRES_URL],
  ["mariadb", process.env.CAHIER_TEST_RUNTIME_MARIADB_URL],
  ["libsql", process.env.CAHIER_TEST_RUNTIME_LIBSQL_URL],
];

export function openEngine(driver, url) {
  if (driver === "sqlite") return openLocalSqlite();
  const db = openPortableDatabase({
    driver,
    url,
    authToken: "local-test-token",
  });
  const suffix = randomBytes(5).toString("hex");
  const tables = new Set();
  const scope = (sql) =>
    sql.replace(/\bcahier_\w+\b/g, (entry) => {
      const name = `${entry}_${suffix}`;
      if (sql.includes(`CREATE TABLE IF NOT EXISTS ${entry} `))
        tables.add(name);
      return name;
    });
  const statements = (tx) => ({
    execute: (sql, args) => tx.execute(scope(sql), args),
    query: (sql, args) => tx.query(scope(sql), args),
  });
  return {
    ...statements(db),
    dialect: db.dialect,
    transaction: (run) => db.transaction((tx) => run(statements(tx))),
    async close() {
      try {
        for (const name of tables)
          await db.execute(`DROP TABLE IF EXISTS ${name}`);
      } finally {
        await db.close();
      }
    },
  };
}

export function memoryBlobs() {
  const data = new Map();
  return {
    data,
    async write(key, body) {
      data.set(key, new Uint8Array(await new Response(body).arrayBuffer()));
    },
    async open(key, range) {
      const bytes = data.get(key);
      if (!bytes) return null;
      return new Response(
        range ? bytes.slice(range.offset, range.offset + range.length) : bytes,
      ).body;
    },
    async remove(key) {
      data.delete(key);
    },
  };
}
