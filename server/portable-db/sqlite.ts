import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  sqlTransaction,
  type SqlDatabase,
  type SqlExecutor,
  type SqlValue,
} from "./database.ts";

function values(args: readonly SqlValue[]) {
  return args.map((value) =>
    typeof value === "boolean" ? Number(value) : value,
  );
}

export function openLocalSqlite(path = ":memory:"): SqlDatabase {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const connection = new DatabaseSync(path);
  connection.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  let pending = Promise.resolve();
  function serialize<T>(run: () => Promise<T>) {
    const operation = pending.then(run);
    pending = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  const executor: SqlExecutor = {
    async query<Row>(sql: string, args = []) {
      return connection.prepare(sql).all(...values(args)) as Row[];
    },
    async execute(sql, args = []) {
      const result = connection.prepare(sql).run(...values(args));
      return { changes: Number(result.changes) };
    },
  };
  return {
    dialect: "sqlite",
    query: (sql, args) => serialize(() => executor.query(sql, args)),
    execute: (sql, args) => serialize(() => executor.execute(sql, args)),
    transaction: (run) =>
      serialize(() => sqlTransaction(executor, run, () => connection.close())),
    close: () => serialize(async () => connection.close()),
  };
}
