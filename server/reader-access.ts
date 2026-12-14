import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "./database.ts";
import type { ReaderGrant } from "../shared/reader-access.ts";

const input = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("google"),
      email: z.string().trim().toLowerCase().email().max(254),
    })
    .strict(),
  z
    .object({
      kind: z.literal("key"),
      label: z.string().trim().min(1).max(100),
    })
    .strict(),
]);
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const fields = `id,kind,label,email,created_at AS createdAt,last_used_at AS lastUsedAt,revoked_at AS revokedAt`;

export class ReaderAccess {
  private db: Database;
  private adminEmail?: string;
  constructor(db: Database, adminEmail?: string) {
    this.db = db;
    this.adminEmail = adminEmail;
    db.exec(`CREATE TABLE IF NOT EXISTS reader_grants (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('google','key')),
      label TEXT NOT NULL, email TEXT, key_hash TEXT UNIQUE, subject TEXT,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS reader_email_active ON reader_grants(email) WHERE kind='google' AND revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS reader_grants_active ON reader_grants(revoked_at);`);
  }
  list(): ReaderGrant[] {
    return this.db
      .prepare<ReaderGrant>(
        `SELECT ${fields} FROM reader_grants ORDER BY revoked_at IS NOT NULL, created_at DESC, id LIMIT 200`,
      )
      .all();
  }
  create(value: unknown): { grant: ReaderGrant; key?: string } {
    const parsed = input.safeParse(value);
    if (!parsed.success)
      throw new Error(
        "Indiquez une adresse Google valide ou un nom de clé (100 caractères maximum).",
      );
    const data = parsed.data;
    if (data.kind === "google" && data.email === this.adminEmail)
      throw new Error("Ce compte conserve son accès administrateur.");
    return this.db.transaction(() => {
      if (
        this.db
          .prepare<{ count: number }>(
            "SELECT COUNT(*) AS count FROM reader_grants WHERE revoked_at IS NULL",
          )
          .get()!.count >= 100
      )
        throw new Error("La limite de 100 accès lecteurs actifs est atteinte.");
      if (
        data.kind === "google" &&
        this.db
          .prepare(
            "SELECT id FROM reader_grants WHERE email=? AND revoked_at IS NULL",
          )
          .get(data.email)
      )
        throw new Error("Ce compte est déjà autorisé en consultation.");
      const grant: ReaderGrant = {
        id: randomUUID(),
        kind: data.kind,
        label: data.kind === "google" ? data.email : data.label,
        email: data.kind === "google" ? data.email : null,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        revokedAt: null,
      };
      const key =
        data.kind === "key"
          ? `lm_read_${randomBytes(32).toString("base64url")}`
          : undefined;
      this.db
        .prepare(
          "INSERT INTO reader_grants(id,kind,label,email,key_hash,created_at) VALUES(?,?,?,?,?,?)",
        )
        .run(
          grant.id,
          grant.kind,
          grant.label,
          grant.email,
          key ? digest(key) : null,
          grant.createdAt,
        );
      return { grant, ...(key ? { key } : {}) };
    });
  }
  active(id: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT id FROM reader_grants WHERE id=? AND revoked_at IS NULL",
        )
        .get(id),
    );
  }
  revoke(id: string) {
    // Keep revoked identities: re-authorizing an email creates a new ID, so old sessions stay invalid.
    this.db
      .prepare(
        "UPDATE reader_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?",
      )
      .run(new Date().toISOString(), id);
  }
  key(value: unknown): string | undefined {
    if (typeof value !== "string" || !/^lm_read_[A-Za-z0-9_-]{43}$/.test(value))
      return;
    const row = this.db
      .prepare<{ id: string }>(
        "SELECT id FROM reader_grants WHERE key_hash=? AND revoked_at IS NULL",
      )
      .get(digest(value));
    if (!row) return;
    this.used(row.id);
    return row.id;
  }
  google(email: string, subject: string): string {
    return this.db.transaction(() => {
      const row = this.db
        .prepare<{ id: string; subject: string | null }>(
          "SELECT id,subject FROM reader_grants WHERE email=? AND kind='google' AND revoked_at IS NULL",
        )
        .get(email);
      if (!row || (row.subject !== null && row.subject !== subject))
        throw new Error("Compte non autorisé.");
      if (row.subject === null)
        this.db
          .prepare("UPDATE reader_grants SET subject=? WHERE id=?")
          .run(subject, row.id);
      this.used(row.id);
      return row.id;
    });
  }
  private used(id: string) {
    this.db
      .prepare("UPDATE reader_grants SET last_used_at=? WHERE id=?")
      .run(new Date().toISOString(), id);
  }
}
