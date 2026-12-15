import type { Database } from "../server/database.ts";
export { sqliteSessions as durableSessions } from "../server/sqlite-sessions.ts";

export function durableDatabase(storage: DurableObjectStorage): Database {
  let reads = 0,
    writes = 0;
  const execute = (
    sql: string,
    args: import("../server/database.ts").SqlValue[] = [],
  ) => {
    const cursor = storage.sql.exec(sql, ...args);
    const rows = cursor.toArray();
    reads += cursor.rowsRead;
    writes += cursor.rowsWritten;
    return { rows, changes: cursor.rowsWritten };
  };
  return {
    metrics: () => ({ reads, writes }),
    exec(sql) {
      execute(sql);
    },
    prepare<Row>(sql: string) {
      return {
        all(...args) {
          return execute(sql, args).rows as Row[];
        },
        get(...args) {
          return execute(sql, args).rows[0] as Row | undefined;
        },
        run(...args) {
          return { changes: execute(sql, args).changes };
        },
      };
    },
    transaction(fn) {
      return storage.transactionSync(fn);
    },
    close() {},
  };
}
