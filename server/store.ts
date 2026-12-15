import type { Database, Statement } from "./database.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createStore } from "./archive.ts";
export {
  CATEGORIES,
  STATUSES,
  MAX_FILE_SIZE,
  validateRecord,
} from "./archive.ts";

export function openStore(
  path = ":memory:",
  previousImportOrigin = process.env.CAHIER_PREVIOUS_IMPORT_ORIGIN,
) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const connection = new DatabaseSync(path);
  connection.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  const db: Database = {
    prepare<Row>(sql: string): Statement<Row> {
      const statement = connection.prepare(sql);
      return {
        all: (...args) => statement.all(...args) as Row[],
        get: (...args) => statement.get(...args) as Row | undefined,
        run: (...args) => statement.run(...args),
      };
    },
    exec: (sql) => connection.exec(sql),
    close: () => connection.close(),
    transaction(fn) {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        connection.exec("COMMIT");
        return result;
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return createStore(db, previousImportOrigin);
}
