import type { Database } from "../server/database.ts";
import type { Session, SessionStore } from "../shared/types.ts";
import { createHash } from "node:crypto";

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

export function durableSessions(
  db: Database,
  credentialEpoch: string,
): SessionStore {
  db.exec(
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, role TEXT NOT NULL, expiry INTEGER NOT NULL)",
  );
  // Separate table: an older Worker cannot accidentally accept managed reader sessions after rollback.
  db.exec(
    "CREATE TABLE IF NOT EXISTS reader_sessions (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, grant_id TEXT NOT NULL, expiry INTEGER NOT NULL)",
  );
  // Session IDs come from crypto.randomBytes(32). The epoch incorporates the
  // service keys so rotating them invalidates sessions at the next lookup.
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const epoch = digest(credentialEpoch);
  return {
    set(id, value) {
      db.transaction(() => {
        const hash = digest(id);
        if (value.grantId) {
          db.prepare("DELETE FROM sessions WHERE id=?").run(hash);
          db.prepare(
            "INSERT OR REPLACE INTO reader_sessions VALUES (?,?,?,?)",
          ).run(hash, epoch, value.grantId, value.expiry);
        } else {
          db.prepare("DELETE FROM reader_sessions WHERE id=?").run(hash);
          db.prepare("INSERT OR REPLACE INTO sessions VALUES (?,?,?,?)").run(
            hash,
            epoch,
            value.role,
            value.expiry,
          );
        }
      });
    },
    get(id) {
      const row = db
        .prepare<Session & { grantId: string | null }>(
          "SELECT role,expiry,NULL AS grantId FROM sessions WHERE id=? AND epoch=? UNION ALL SELECT 'reader' AS role,expiry,grant_id AS grantId FROM reader_sessions WHERE id=? AND epoch=?",
        )
        .get(digest(id), epoch, digest(id), epoch);
      return row
        ? {
            role: row.role,
            expiry: row.expiry,
            ...(row.grantId ? { grantId: row.grantId } : {}),
          }
        : undefined;
    },
    delete(id) {
      db.prepare("DELETE FROM sessions WHERE id=?").run(digest(id));
      db.prepare("DELETE FROM reader_sessions WHERE id=?").run(digest(id));
    },
    prune() {
      db.prepare("DELETE FROM sessions WHERE expiry<? OR epoch!=?").run(
        Date.now(),
        epoch,
      );
      db.prepare("DELETE FROM reader_sessions WHERE expiry<? OR epoch!=?").run(
        Date.now(),
        epoch,
      );
    },
  };
}
