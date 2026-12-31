import type { Database } from "./database.ts";
import type {
  Category,
  Status,
  Revision,
  Version,
  DocumentSummary,
  DocumentDetail,
  Publication,
  PublicationChange,
  PublicationResult,
} from "../shared/types.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../shared/branding.ts";
import { fold } from "../shared/search.ts";
import { localDate } from "./schedule.ts";
import { decodeText, withoutNul } from "./text-encoding.ts";

export const CATEGORIES = [
  "travaux",
  "resultats",
  "hypotheses",
  "sources",
  "veille",
  "plan",
  "correspondance",
];
export const STATUSES = ["a_verifier", "documente", "indecidable", "hypothese"];
export const MAX_FILE_SIZE = 10 * 1024 * 1024;
const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const cleanAsBefore = (s: unknown, max = 500) =>
  typeof s === "string" ? s.trim().slice(0, max) : "";
const clean = (s: unknown, max = 500) =>
  cleanAsBefore(typeof s === "string" ? withoutNul(s) : s, max);
const isText = (filename: string) =>
  /\.(md|markdown|txt|csv|json)$/i.test(filename);

export function validateRecord(input: unknown, previousImportOrigin?: string) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Document invalide.");
  const record = input as Record<string, unknown>;
  const sourceKey =
    typeof record.sourceKey === "string" ? record.sourceKey.trim() : "";
  if (
    !sourceKey ||
    sourceKey.length > 500 ||
    sourceKey.includes("..") ||
    // eslint-disable-next-line no-control-regex -- Control characters cannot identify an archive path.
    /[\x00-\x1f]/.test(sourceKey) ||
    sourceKey.startsWith("/")
  )
    throw new Error("Identifiant de source invalide.");
  let blob;
  if (typeof record.dataBase64 === "string") {
    // A repeated capture group over multi-megabyte input overflows V8's stack.
    // Keep alphabet/padding validation linear, with the same accepted encoding.
    if (
      record.dataBase64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(record.dataBase64)
    )
      throw new Error("Encodage de fichier invalide.");
    blob = Buffer.from(record.dataBase64, "base64");
  } else if (typeof record.content === "string")
    blob = Buffer.from(record.content);
  else throw new Error("Le contenu du document est requis.");
  if (blob.length > MAX_FILE_SIZE)
    throw new Error("Un document dépasse la limite de 10 Mo.");
  const describe = (read: typeof clean, decode: () => string) => {
    const filename = read(record.filename || sourceKey.split("/").at(-1), 200);
    const body = isText(filename) ? decode() : "";
    return {
      filename,
      body,
      title: read(
        record.title ||
          body.match(/^#\s+(.+)$/m)?.[1] ||
          filename.replace(/\.[^.]+$/, "").replace(/[_-]/g, " "),
        200,
      ),
      sourceUrl: read(record.sourceUrl, 2000) || null,
      origin: read(record.origin || "Import manuel", 200),
    };
  };
  const { filename, body, title, sourceUrl, origin } = describe(
    clean,
    () => decodeText(blob).text,
  );
  const category = record.category || "sources";
  const status = record.status || "a_verifier";
  if (
    !CATEGORIES.includes(String(category)) ||
    !STATUSES.includes(String(status))
  )
    throw new Error("Catégorie ou statut invalide.");
  const sourceDate =
    typeof record.sourceDate === "string"
      ? record.sourceDate.trim() || null
      : (record.sourceDate ?? null);
  if (
    sourceDate &&
    (typeof sourceDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ||
      Number.isNaN(Date.parse(sourceDate)) ||
      new Date(sourceDate).toISOString().slice(0, 10) !== sourceDate)
  )
    throw new Error("Date de source invalide.");
  if (sourceUrl) {
    let url;
    try {
      url = new URL(sourceUrl);
    } catch {
      throw new Error("URL de source invalide.");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error("URL de source invalide.");
  }
  const sourceRevision = clean(record.sourceRevision, 200) || null;
  const metadata = {
    title,
    category: category as Category,
    status: status as Status,
    sourceDate: sourceDate as string | null,
    sourceUrl,
    origin,
    filename,
  };
  const fingerprint = (described: string) =>
    createHash("sha256").update(described).update(blob).digest("hex");
  const recordHash = fingerprint(JSON.stringify(metadata));
  const importOrigins = [
    ...new Set(
      [
        FILE_IMPORT_ORIGIN,
        LEGACY_LIBRARY_IMPORT_ORIGIN,
        clean(previousImportOrigin, 200),
      ].filter(Boolean),
    ),
  ];
  let equivalents: string[] | undefined;
  // The actual provenance remains part of the stored fingerprint. A configured
  // historical label is equivalent only for file import deduplication.
  const hashesForComparison = () => {
    if (equivalents) return equivalents;
    // Earlier versions kept U+0000 and read UTF-16 as UTF-8.
    const { body: _, ...before } = describe(cleanAsBefore, () =>
      blob.toString("utf8"),
    );
    const descriptions = [metadata, { ...metadata, ...before }].flatMap(
      (described) =>
        (importOrigins.includes(described.origin)
          ? [described.origin, ...importOrigins]
          : [described.origin]
        ).map((label) => JSON.stringify({ ...described, origin: label })),
    );
    equivalents = [...new Set(descriptions)].map(fingerprint);
    return equivalents;
  };
  return {
    sourceKey,
    sourceRevision,
    ...metadata,
    blob,
    body,
    hash: recordHash,
    hashesForComparison,
    matchesHash(previous: string | undefined) {
      return previous !== undefined && hashesForComparison().includes(previous);
    },
  };
}

export function createStore(db: Database, previousImportOrigin?: string) {
  const previousOrigin = clean(previousImportOrigin, 200);
  const displayOrigin = (origin: string) =>
    previousOrigin && origin === previousOrigin ? FILE_IMPORT_ORIGIN : origin;
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS publications (id TEXT PRIMARY KEY, date TEXT NOT NULL, created_at TEXT NOT NULL, mode TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_daily ON publications(date) WHERE mode='daily';
    CREATE TABLE IF NOT EXISTS revisions (
      id INTEGER PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id), version INTEGER NOT NULL,
      title TEXT NOT NULL, category TEXT NOT NULL, status TEXT NOT NULL, source_date TEXT, source_url TEXT,
      origin TEXT NOT NULL, filename TEXT NOT NULL, body TEXT NOT NULL, blob BLOB NOT NULL, hash TEXT NOT NULL,
      imported_at TEXT NOT NULL, publication_id TEXT REFERENCES publications(id), UNIQUE(document_id, version)
    );
    CREATE TABLE IF NOT EXISTS revision_chunks (revision_id INTEGER NOT NULL REFERENCES revisions(id), position INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(revision_id,position));
    CREATE INDEX IF NOT EXISTS revisions_document ON revisions(document_id, version);
    CREATE INDEX IF NOT EXISTS revisions_publication ON revisions(publication_id);
    CREATE INDEX IF NOT EXISTS revisions_publication_document ON revisions(publication_id,document_id);
  `);
  if (
    !db
      .prepare("PRAGMA table_info(revisions)")
      .all()
      .some((column) => column.name === "source_revision")
  )
    db.exec("ALTER TABLE revisions ADD COLUMN source_revision TEXT");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS revisions_source_id ON revisions(document_id,source_revision) WHERE source_revision IS NOT NULL",
  );
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)").run(
    "instanceId",
    randomUUID(),
  );
  function payload(revision: { id: number; blob?: Uint8Array }) {
    const chunks = db
      .prepare<{ data: Uint8Array }>(
        "SELECT data FROM revision_chunks WHERE revision_id=? ORDER BY position",
      )
      .all(revision.id);
    if (chunks.length)
      return Buffer.concat(chunks.map((c) => Buffer.from(c.data)));
    if (revision.blob) return Buffer.from(revision.blob);
    const legacy = db
      .prepare<{ blob: Uint8Array }>("SELECT blob FROM revisions WHERE id=?")
      .get(revision.id);
    return Buffer.from(legacy?.blob || []);
  }
  const store = {
    db,
    close() {
      db.close();
    },
    getSetting(key: string) {
      return (
        db
          .prepare<{ value: string }>("SELECT value FROM settings WHERE key=?")
          .get(key)?.value ?? null
      );
    },
    setSetting(key: string, value: string) {
      db.prepare(
        "INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run(key, value);
    },
    import(
      records: unknown,
      now = new Date(),
      {
        historical = false,
        beforeCommit,
      }: { historical?: boolean; beforeCommit?: () => void } = {},
    ) {
      if (!Array.isArray(records) || !records.length || records.length > 1000)
        throw new Error("Importer entre 1 et 1 000 documents.");
      // Validate everything before writing: a malformed batch never partially replaces history.
      const validated = records.map((record) =>
        validateRecord(record, previousOrigin),
      );
      if (
        validated.reduce((sum, r) => sum + r.blob.length, 0) >
        100 * 1024 * 1024
      )
        throw new Error("Le lot dépasse 100 Mo.");
      const result = { added: 0, updated: 0, unchanged: 0 };
      return db.transaction(() => {
        for (const r of validated) {
          const id = hash(r.sourceKey).slice(0, 24);
          const knownSource =
            r.sourceRevision &&
            db
              .prepare<{ hash: string }>(
                "SELECT hash FROM revisions WHERE document_id=? AND source_revision=?",
              )
              .get(id, r.sourceRevision);
          if (knownSource && !r.matchesHash(knownSource.hash))
            throw new Error(
              "Cette version source existe déjà avec un contenu différent.",
            );
          const previous = db
            .prepare<Revision & { blob: Uint8Array }>(
              "SELECT * FROM revisions WHERE document_id=? ORDER BY version DESC LIMIT 1",
            )
            .get(id);
          if (
            knownSource ||
            (!r.sourceRevision &&
              (r.matchesHash(previous?.hash) ||
                (historical &&
                  db
                    .prepare(
                      `SELECT 1 FROM revisions WHERE document_id=? AND hash IN (${r
                        .hashesForComparison()
                        .map(() => "?")
                        .join(",")})`,
                    )
                    .get(id, ...r.hashesForComparison()))))
          ) {
            result.unchanged++;
            continue;
          }
          db.prepare("INSERT OR IGNORE INTO documents VALUES (?,?)").run(
            id,
            r.sourceKey,
          );
          db.prepare(
            `INSERT INTO revisions(document_id,version,title,category,status,source_date,source_url,origin,filename,body,blob,hash,imported_at,source_revision)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            id,
            (previous?.version || 0) + 1,
            r.title,
            r.category,
            r.status,
            r.sourceDate,
            r.sourceUrl,
            r.origin,
            r.filename,
            "",
            Buffer.alloc(0),
            r.hash,
            now.toISOString(),
            r.sourceRevision,
          );
          const revision = db
            .prepare<{ id: number }>(
              "SELECT id FROM revisions WHERE document_id=? AND version=?",
            )
            .get(id, (previous?.version || 0) + 1);
          for (
            let offset = 0, position = 0;
            offset < r.blob.length;
            offset += 262144, position++
          ) {
            db.prepare("INSERT INTO revision_chunks VALUES (?,?,?)").run(
              revision!.id,
              position,
              r.blob.subarray(offset, offset + 262144),
            );
          }
          if (previous) result.updated++;
          else result.added++;
        }
        beforeCommit?.();
        return result;
      });
    },
    list({ pending = false, q = "", category = "" } = {}) {
      const rows = db
        .prepare<
          Omit<DocumentSummary, "bytes" | "excerpt"> & { legacy_bytes: number }
        >(
          `SELECT r.id AS revision_id, r.document_id AS id, d.source_key, r.version, r.title, r.category, r.status,
          r.source_date, r.source_url, r.origin, r.filename, r.imported_at, r.publication_id, r.hash,
          length(r.blob) AS legacy_bytes
        FROM revisions r JOIN documents d ON d.id=r.document_id
        WHERE r.id=(SELECT max(r2.id) FROM revisions r2 WHERE r2.document_id=r.document_id ${pending ? "" : "AND r2.publication_id IS NOT NULL"})
        ORDER BY coalesce(r.source_date,r.imported_at) DESC, r.id DESC`,
        )
        .all();
      const search = fold(withoutNul(q)).split(/\s+/).filter(Boolean);
      const found = [];
      for (const { legacy_bytes: _legacyBytes, ...r } of rows) {
        if (category && r.category !== category) continue;
        const data = payload({ id: r.revision_id });
        const body = isText(r.filename) ? decodeText(data).text : "";
        if (search.length) {
          const searched = fold(`${r.title} ${body} ${r.filename}`);
          if (!search.every((term) => searched.includes(term))) continue;
        }
        found.push({
          ...r,
          origin: displayOrigin(r.origin),
          bytes: data.length,
          excerpt: body
            .replace(/^#+\s.*$/gm, "")
            .replace(/[*_`#]/g, "")
            .trim()
            .slice(0, 240),
        });
      }
      return found;
    },
    document(
      id: string,
      version?: number | null,
      pending = false,
    ): DocumentDetail | null {
      const visibility = pending ? "" : "AND publication_id IS NOT NULL";
      const r = version
        ? db
            .prepare<Revision & { blob: Uint8Array }>(
              `SELECT * FROM revisions WHERE document_id=? AND version=? ${visibility}`,
            )
            .get(id, version)
        : db
            .prepare<Revision & { blob: Uint8Array }>(
              `SELECT * FROM revisions WHERE document_id=? ${visibility} ORDER BY version DESC LIMIT 1`,
            )
            .get(id);
      if (!r) return null;
      const { blob: _legacyBlob, ...record } = r;
      const blob = payload(r);
      return {
        ...record,
        origin: displayOrigin(record.origin),
        body: isText(record.filename) ? decodeText(blob).text : "",
        bytes: blob.length,
        versions: db
          .prepare<Version>(
            `SELECT version,imported_at,publication_id,source_date FROM revisions WHERE document_id=? ${visibility} ORDER BY version DESC`,
          )
          .all(id),
      };
    },
    download(id: string, version: number) {
      const r = db
        .prepare<{ id: number; filename: string; blob: Uint8Array }>(
          "SELECT id,filename,blob FROM revisions WHERE document_id=? AND version=? AND publication_id IS NOT NULL",
        )
        .get(id, version);
      return r ? { filename: r.filename, blob: payload(r) } : undefined;
    },
    pendingCount() {
      return db
        .prepare<{ count: number }>(
          "SELECT count(*) AS count FROM revisions WHERE publication_id IS NULL",
        )
        .get()!.count;
    },
    publications() {
      return db
        .prepare<Omit<Publication, "changes">>(
          "SELECT * FROM publications ORDER BY created_at DESC, rowid DESC",
        )
        .all()
        .map((p) => ({
          ...p,
          changes: db
            .prepare<PublicationChange>(
              `SELECT r.document_id AS id, r.title, r.category, r.status, min(r.version) AS from_version, max(r.version) AS to_version, count(*) AS revisions
          FROM revisions r WHERE publication_id=? GROUP BY document_id ORDER BY r.id`,
            )
            .all(p.id),
        }));
    },
    publish({
      mode = "manual",
      date,
      now = new Date(),
    }: {
      mode?: string;
      date?: string;
      now?: Date;
    } = {}): PublicationResult | null {
      date ||= localDate(now);
      return db.transaction(() => {
        if (
          mode === "daily" &&
          (store.getSetting("lastDailyDate") || "") >= date
        ) {
          return null;
        }
        const count = store.pendingCount();
        let id = null;
        if (count) {
          id = randomUUID();
          db.prepare("INSERT INTO publications VALUES (?,?,?,?)").run(
            id,
            date,
            now.toISOString(),
            mode,
          );
          db.prepare(
            "UPDATE revisions SET publication_id=? WHERE publication_id IS NULL",
          ).run(id);
        }
        if (mode === "daily") store.setSetting("lastDailyDate", date);
        store.setSetting("lastPublicationCheck", now.toISOString());
        return id ? { id, count, date } : null;
      });
    },
  };
  return store;
}

export type Store = ReturnType<typeof createStore>;
