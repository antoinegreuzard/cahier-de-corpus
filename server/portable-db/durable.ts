import type { SqlDatabase, SqlExecutor, SqlValue } from "./database.ts";

type DurableSqlValue = string | number | null | ArrayBuffer;
interface DurableStorage {
  sql: {
    exec(
      sql: string,
      ...args: DurableSqlValue[]
    ): {
      toArray(): unknown[];
      rowsWritten: number;
    };
  };
  transaction<T>(callback: () => Promise<T>): Promise<T>;
}

function values(args: readonly SqlValue[]): DurableSqlValue[] {
  return args.map((value) => {
    if (value instanceof Uint8Array) return Uint8Array.from(value).buffer;
    if (typeof value === "boolean") return Number(value);
    if (typeof value === "bigint") return value.toString();
    return value;
  });
}

export function openDurableSqlite(storage: DurableStorage): SqlDatabase {
  const executor: SqlExecutor = {
    async query<Row>(sql: string, args = []) {
      return storage.sql.exec(sql, ...values(args)).toArray() as Row[];
    },
    async execute(sql, args = []) {
      return { changes: storage.sql.exec(sql, ...values(args)).rowsWritten };
    },
  };
  return {
    ...executor,
    dialect: "sqlite",
    // On SQLite Durable Objects, SQL calls in the async storage transaction
    // participate in its commit/rollback. Only database I/O belongs in run.
    transaction: (run) => storage.transaction(() => run(executor)),
    async close() {},
  };
}
