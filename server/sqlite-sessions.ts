import type { Database } from "./database.ts";
import type { Session, SessionStore } from "../shared/types.ts";
import { createHash, randomBytes, scryptSync } from "node:crypto";

export function sqliteSessions(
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
  // Session IDs have 256 bits of entropy. The credential epoch also includes
  // operator-supplied values, so derive it with a persistent per-database salt.
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const saltKey = "portableSessionEpochSalt";
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)").run(
    saltKey,
    randomBytes(32).toString("hex"),
  );
  const salt = db
    .prepare<{ value: string }>("SELECT value FROM settings WHERE key=?")
    .get(saltKey)?.value;
  if (!salt) throw new Error("SESSION_EPOCH_SALT_MISSING");
  const epoch = scryptSync(credentialEpoch, salt, 32).toString("hex");
  // Match existing SHA-256 epochs only during migration. All writes use scrypt.
  // codeql[js/insufficient-password-hash]
  const legacy = createHash("sha256").update(credentialEpoch).digest("hex");
  db.transaction(() => {
    db.prepare("UPDATE sessions SET epoch=? WHERE epoch=?").run(epoch, legacy);
    db.prepare("UPDATE reader_sessions SET epoch=? WHERE epoch=?").run(
      epoch,
      legacy,
    );
  });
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
