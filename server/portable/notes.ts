import { createHash, randomUUID } from "node:crypto";
import { composed } from "../../shared/corpus.ts";
import { fileFormat, fold } from "../../shared/search.ts";
import { FILE_IMPORT_ORIGIN } from "../../shared/branding.ts";
import type {
  DocumentDetail,
  DocumentSummary,
  ImportResult,
  PublicationChange,
  PublicationItems,
  PublicationResult,
  PublicationSummary,
  Version,
} from "../../shared/types.ts";
import { validateRecord } from "../archive.ts";
import { requireCorpus } from "../corpus.ts";
import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import { dueDate, localDate, nextPublication } from "../schedule.ts";
import { decodeText, withoutNul } from "../text-encoding.ts";
import type { PortableBlobStore } from "./blobs.ts";
import { backgroundRepair } from "./repair.ts";
import { exactLike } from "./schema.ts";

type NoteVersion = Omit<DocumentDetail, "body" | "versions"> & {
  storage_key: string;
  excerpt: string;
  source_revision_hash: string | null;
};
type PublicationRow = Omit<
  PublicationSummary,
  "source" | "removed" | "preview" | "href"
> & { preview: string };
type WriteState = { next_revision: number; last_daily: string };
type ChangeRow = Pick<
  NoteVersion,
  "document_id" | "version" | "title" | "category" | "status"
>;

const textFile = (name: string) => /\.(md|markdown|txt|csv|json)$/i.test(name);
const searchQueryLimit = 300;
const searchChunkBytes = 128 * 1024;
// Cover the UTF-8 expansion of a folded query across a chunk boundary.
const searchOverlapBytes = 4 * 1024;
const searchBatchSize = 40;
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const excerpt = (text: string) =>
  text
    .replace(/^#+\s.*$/gm, "")
    .replace(/[*_`#]/g, "")
    .trim()
    .slice(0, 240);
const decoded = async (body: ReadableStream<Uint8Array>) =>
  decodeText(new Uint8Array(await new Response(body).arrayBuffer())).text;
const stream = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.length) controller.enqueue(bytes);
      controller.close();
    },
  });

function versionChanges(rows: ChangeRow[]): PublicationChange[] {
  const result = new Map<string, PublicationChange>();
  for (const { document_id: id, title, category, status, version } of rows) {
    const previous = result.get(id);
    result.set(id, {
      id,
      title,
      category,
      status,
      from_version: previous?.from_version ?? Number(version),
      to_version: Number(version),
      revisions: (previous?.revisions ?? 0) + 1,
    });
  }
  return [...result.values()];
}

async function* base64(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let carry = Buffer.alloc(0);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const data = Buffer.concat([carry, value]);
      const length = data.length - (data.length % 3);
      for (let offset = 0; offset < length; offset += 48 * 1024)
        yield data.toString(
          "base64",
          offset,
          Math.min(offset + 48 * 1024, length),
        );
      carry = data.subarray(length);
    }
    if (carry.length) yield carry.toString("base64");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createPortableNotes(
  db: SqlDatabase,
  blobs: PortableBlobStore,
  previousImportOrigin?: string,
) {
  const previousOrigin = previousImportOrigin?.trim().slice(0, 200);
  const displayOrigin = (origin: string) =>
    previousOrigin && origin === previousOrigin ? FILE_IMPORT_ORIGIN : origin;
  const searchBlob =
    db.dialect === "postgres"
      ? "BYTEA"
      : db.dialect === "mariadb"
        ? "MEDIUMBLOB"
        : "BLOB";
  const contains =
    db.dialect === "postgres"
      ? "POSITION(? IN chunk.content)"
      : "INSTR(chunk.content,?)";
  const indexing = new Map<number, Promise<boolean>>();

  async function initialize() {
    const suffix =
      db.dialect === "mariadb"
        ? " ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4"
        : "";
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS cahier_notes (
      id VARCHAR(24) PRIMARY KEY, source_key VARCHAR(500) NOT NULL)${suffix}`,
      `CREATE TABLE IF NOT EXISTS cahier_note_versions (
      id INTEGER PRIMARY KEY, document_id VARCHAR(24) NOT NULL, version INTEGER NOT NULL,
      title VARCHAR(200) NOT NULL, category VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL,
      source_date VARCHAR(10), source_url VARCHAR(2000), origin VARCHAR(200) NOT NULL,
      filename VARCHAR(200) NOT NULL, hash VARCHAR(64) NOT NULL, imported_at VARCHAR(30) NOT NULL,
      publication_id VARCHAR(64), source_revision VARCHAR(200), source_revision_hash VARCHAR(64),
      storage_key VARCHAR(180) NOT NULL, bytes INTEGER NOT NULL, excerpt VARCHAR(240) NOT NULL,
      UNIQUE(document_id,version), UNIQUE(document_id,source_revision_hash))${suffix}`,
      `CREATE TABLE IF NOT EXISTS cahier_note_search (
      revision_id INTEGER NOT NULL, part INTEGER NOT NULL, content ${searchBlob} NOT NULL,
      PRIMARY KEY(revision_id,part))${suffix}`,
      `CREATE TABLE IF NOT EXISTS cahier_note_publications (
      id VARCHAR(64) PRIMARY KEY, date VARCHAR(10) NOT NULL, created_at VARCHAR(30) NOT NULL,
      mode VARCHAR(12) NOT NULL, files INTEGER NOT NULL, added INTEGER NOT NULL,
      updated INTEGER NOT NULL, preview TEXT NOT NULL, first_revision INTEGER NOT NULL)${suffix}`,
      `CREATE TABLE IF NOT EXISTS cahier_note_state (
      id INTEGER PRIMARY KEY, next_revision INTEGER NOT NULL, last_daily VARCHAR(10) NOT NULL)${suffix}`,
    ])
      await db.execute(statement);
    await db.execute(
      db.dialect === "mariadb"
        ? "INSERT IGNORE INTO cahier_note_state (id,next_revision,last_daily) VALUES (1,1,'')"
        : "INSERT INTO cahier_note_state (id,next_revision,last_daily) VALUES (1,1,'') ON CONFLICT(id) DO NOTHING",
    );
  }

  // Earlier versions read UTF-16 notes as UTF-8. The two bytes of the mark
  // became replacement characters. They also kept U+0000.
  const misread = async (after: string) =>
    (
      await db.query<Pick<NoteVersion, "id" | "filename" | "storage_key">>(
        `SELECT v.id,v.filename,v.storage_key FROM cahier_note_versions v
         WHERE v.id>? AND (${exactLike(db, "v.excerpt")} OR EXISTS
           (SELECT 1 FROM cahier_note_search chunk
            WHERE chunk.revision_id=v.id AND ${contains}>0))
         ORDER BY v.id LIMIT 8`,
        [Number(after), "\ufffd\ufffd%", Buffer.from([0])],
      )
    ).map((row) => ({ ...row, key: String(row.id) }));
  const repair = backgroundRepair(db, {
    name: "noteText",
    done: "utf-16",
    needed: async () => (await misread("0")).length > 0,
    next: misread,
    prepare: readText,
    async apply(tx, { key }, text) {
      if (!text) return;
      await lock(tx);
      await tx.execute("UPDATE cahier_note_versions SET excerpt=? WHERE id=?", [
        excerpt(text),
        Number(key),
      ]);
      // The next search indexes the text again.
      await tx.execute("DELETE FROM cahier_note_search WHERE revision_id=?", [
        Number(key),
      ]);
    },
  });

  async function lock(transaction: SqlExecutor) {
    await transaction.execute(
      "UPDATE cahier_note_state SET next_revision=next_revision WHERE id=1",
    );
    return (
      await transaction.query<WriteState>(
        "SELECT next_revision,last_daily FROM cahier_note_state WHERE id=1",
      )
    )[0];
  }

  async function readText(
    version: Pick<NoteVersion, "filename" | "storage_key">,
  ) {
    if (!textFile(version.filename)) return "";
    const body = await blobs.open(version.storage_key);
    return body ? decoded(body) : "";
  }

  async function indexText(
    tx: SqlExecutor,
    id: number,
    title: string,
    body: string,
    filename: string,
  ) {
    const text = Buffer.from(fold(withoutNul(`${title} ${body} ${filename}`)));
    const parts = Array.from(
      { length: Math.ceil(text.length / searchChunkBytes) },
      (_, part) => {
        const start = part * searchChunkBytes;
        return [
          id,
          part,
          text.subarray(start, start + searchChunkBytes + searchOverlapBytes),
        ];
      },
    );
    for (let offset = 0; offset < parts.length; offset += 6) {
      const batch = parts.slice(offset, offset + 6);
      await tx.execute(
        `INSERT INTO cahier_note_search(revision_id,part,content) VALUES ${batch.map(() => "(?,?,?)").join(",")}`,
        batch.flat(),
      );
    }
  }

  async function backfill(
    row: Pick<NoteVersion, "id" | "title" | "filename" | "storage_key">,
  ) {
    const id = Number(row.id);
    const queued = indexing.get(id);
    if (queued) return queued;
    const migrate = async () => {
      const marker =
        "SELECT 1 FROM cahier_note_search WHERE revision_id=? AND part=0";
      if ((await db.query(marker, [id])).length) return true;
      const body = await blobs.open(row.storage_key);
      if (!body) return false;
      const text = await decoded(body);
      await db.transaction(async (tx) => {
        await lock(tx);
        if (!(await tx.query(marker, [id])).length)
          await indexText(tx, id, row.title, text, row.filename);
      });
      return true;
    };
    const operation = migrate();
    indexing.set(id, operation);
    try {
      return await operation;
    } finally {
      indexing.delete(id);
    }
  }

  async function matchingText(ids: number[], terms: string[]) {
    const matches = new Set<number>();
    const needles = terms.map((term) => Buffer.from(term));
    for (let start = 0; start < ids.length; start += searchBatchSize) {
      let candidates = ids.slice(start, start + searchBatchSize);
      // Bound statement parameters even on SQLite Durable Objects.
      for (
        let offset = 0;
        offset < needles.length && candidates.length;
        offset += searchBatchSize
      ) {
        const batch = needles.slice(offset, offset + searchBatchSize);
        const rows = await db.query<{ revision_id: number }>(
          `SELECT marker.revision_id FROM cahier_note_search marker WHERE marker.part=0
           AND marker.revision_id IN (${candidates.map(() => "?").join(",")})
           ${batch
             .map(
               () => `AND EXISTS (SELECT 1 FROM cahier_note_search chunk
             WHERE chunk.revision_id=marker.revision_id AND ${contains}>0)`,
             )
             .join(" ")}`,
          [...candidates, ...batch],
        );
        candidates = rows.map(({ revision_id }) => Number(revision_id));
      }
      for (const id of candidates) matches.add(id);
    }
    return matches;
  }

  const cleanup = (keys: Iterable<string>) =>
    Promise.allSettled(Array.from(keys, (key) => blobs.remove(key)));

  async function importNotes(
    records: unknown,
    now: Date,
    historical = false,
  ): Promise<ImportResult> {
    if (!Array.isArray(records) || !records.length || records.length > 1000)
      throw new Error("Importer entre 1 et 1 000 documents.");
    const validated = records.map((record) =>
      validateRecord(record, previousOrigin),
    );
    if (
      validated.reduce((size, record) => size + record.blob.length, 0) >
      100 * 1024 * 1024
    )
      throw new Error("Le lot dépasse 100 Mo.");
    const keys = new Set<string>();
    const retained = new Set<string>();
    let writingCompleted = false;
    try {
      const inputs: {
        record: ReturnType<typeof validateRecord>;
        key: string;
      }[] = [];
      for (const record of validated) {
        const key = `notes/${randomUUID()}`;
        keys.add(key);
        await blobs.write(key, stream(record.blob), record.blob.length);
        inputs.push({ record, key });
      }
      const result = await db.transaction(async (transaction) => {
        const state = await lock(transaction);
        let revision = Number(state.next_revision);
        const result: ImportResult = { added: 0, updated: 0, unchanged: 0 };
        for (const { record, key } of inputs) {
          const id = digest(record.sourceKey).slice(0, 24);
          const sourceRevisionHash = record.sourceRevision
            ? digest(record.sourceRevision)
            : null;
          const known =
            sourceRevisionHash &&
            (
              await transaction.query<{ hash: string }>(
                "SELECT hash FROM cahier_note_versions WHERE document_id=? AND source_revision_hash=?",
                [id, sourceRevisionHash],
              )
            )[0];
          if (known && !record.matchesHash(known.hash))
            throw new Error(
              "Cette version source existe déjà avec un contenu différent.",
            );
          const previous = (
            await transaction.query<{ version: number; hash: string }>(
              "SELECT version,hash FROM cahier_note_versions WHERE document_id=? ORDER BY version DESC LIMIT 1",
              [id],
            )
          )[0];
          const unchanged =
            known ||
            (!record.sourceRevision && record.matchesHash(previous?.hash));
          const archived =
            historical &&
            !record.sourceRevision &&
            !unchanged &&
            (
              await transaction.query(
                `SELECT 1 FROM cahier_note_versions WHERE document_id=? AND hash IN (${record
                  .hashesForComparison()
                  .map(() => "?")
                  .join(",")}) LIMIT 1`,
                [id, ...record.hashesForComparison()],
              )
            ).length > 0;
          if (unchanged || archived) {
            result.unchanged++;
            continue;
          }
          if (!previous)
            await transaction.execute(
              "INSERT INTO cahier_notes (id,source_key) VALUES (?,?)",
              [id, record.sourceKey],
            );
          const revisionId = revision++;
          await transaction.execute(
            `INSERT INTO cahier_note_versions (id,document_id,version,title,category,status,source_date,source_url,origin,filename,hash,imported_at,source_revision,source_revision_hash,storage_key,bytes,excerpt)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [
              revisionId,
              id,
              Number(previous?.version ?? 0) + 1,
              record.title,
              record.category,
              record.status,
              record.sourceDate,
              record.sourceUrl,
              record.origin,
              record.filename,
              record.hash,
              now.toISOString(),
              record.sourceRevision,
              sourceRevisionHash,
              key,
              record.blob.length,
              excerpt(record.body),
            ],
          );
          if (textFile(record.filename))
            await indexText(
              transaction,
              revisionId,
              record.title,
              record.body,
              record.filename,
            );
          retained.add(key);
          if (previous) result.updated++;
          else result.added++;
        }
        await transaction.execute(
          "UPDATE cahier_note_state SET next_revision=? WHERE id=1",
          [revision],
        );
        writingCompleted = true;
        return result;
      });
      await cleanup([...keys].filter((key) => !retained.has(key)));
      return result;
    } catch (error) {
      // If the commit reply was lost, its originals could already be visible.
      if (!writingCompleted) await cleanup(keys);
      throw error;
    }
  }

  async function list({
    pending = false,
    q = "",
    category = "",
    folder = "",
    format = "",
    searchPaths = false,
  } = {}): Promise<DocumentSummary[]> {
    const terms = [
      ...new Set(
        fold(withoutNul(q.slice(0, searchQueryLimit)))
          .split(/\s+/)
          .filter(Boolean),
      ),
    ];
    const indexState = terms.length
      ? ", EXISTS(SELECT 1 FROM cahier_note_search s WHERE s.revision_id=v.id AND s.part=0) AS has_search"
      : "";
    const rows = await db.query<
      NoteVersion & {
        source_key: string;
        has_search?: boolean | number | string;
      }
    >(
      `SELECT v.*, n.source_key${indexState} FROM cahier_note_versions v JOIN cahier_notes n ON n.id=v.document_id
       WHERE v.version=(SELECT max(p.version) FROM cahier_note_versions p WHERE p.document_id=v.document_id ${pending ? "" : "AND p.publication_id IS NOT NULL"})
       ORDER BY coalesce(v.source_date,v.imported_at) DESC, v.id DESC`,
    );
    const eligible = rows.filter(
      (row) =>
        (!category || row.category === category) &&
        composed(row.source_key).startsWith(composed(folder)) &&
        (!format || fileFormat(row.source_key) === format),
    );
    const matches = new Set<number>();
    if (terms.length) {
      const candidates: number[] = [];
      for (const row of eligible) {
        const metadata = fold(
          `${row.title} ${row.filename} ${searchPaths ? row.source_key : ""}`,
        );
        const id = Number(row.id);
        if (terms.every((term) => metadata.includes(term))) matches.add(id);
        else if (
          textFile(row.filename) &&
          (Number(row.has_search) || (await backfill(row)))
        )
          candidates.push(id);
      }
      for (const id of await matchingText(candidates, terms)) matches.add(id);
    }
    return eligible
      .filter(({ id }) => !terms.length || matches.has(Number(id)))
      .map(
        ({
          id,
          document_id,
          source_revision: _revision,
          source_revision_hash: _hash,
          storage_key: _key,
          has_search: _indexed,
          ...summary
        }) => ({
          ...summary,
          origin: displayOrigin(summary.origin),
          id: document_id,
          revision_id: Number(id),
          version: Number(summary.version),
          bytes: Number(summary.bytes),
        }),
      );
  }

  async function publishedPaths() {
    const rows = await db.query<{ source_key: string }>(
      `SELECT source_key FROM cahier_notes n WHERE EXISTS (
        SELECT 1 FROM cahier_note_versions v WHERE v.document_id=n.id AND v.publication_id IS NOT NULL
      )`,
    );
    return rows.map(({ source_key }) => source_key);
  }

  async function document(
    id: string,
    version?: number | null,
    metadataOnly = false,
  ): Promise<DocumentDetail | null> {
    const row = (
      await db.query<NoteVersion>(
        `SELECT * FROM cahier_note_versions WHERE document_id=? AND publication_id IS NOT NULL ${version ? "AND version=?" : ""} ORDER BY version DESC LIMIT 1`,
        version ? [id, version] : [id],
      )
    )[0];
    if (!row) return null;
    const {
      storage_key: _key,
      excerpt: _excerpt,
      source_revision_hash: _hash,
      ...revision
    } = row;
    const versions = await db.query<Version>(
      "SELECT version,imported_at,publication_id,source_date FROM cahier_note_versions WHERE document_id=? AND publication_id IS NOT NULL ORDER BY version DESC",
      [id],
    );
    return {
      ...revision,
      origin: displayOrigin(revision.origin),
      id: Number(row.id),
      version: Number(row.version),
      bytes: Number(row.bytes),
      body: metadataOnly ? "" : await readText(row),
      versions: versions.map((item) => ({
        ...item,
        version: Number(item.version),
      })),
    };
  }

  async function download(id: string, version: number) {
    const row = (
      await db.query<Pick<NoteVersion, "storage_key" | "filename" | "bytes">>(
        "SELECT storage_key,filename,bytes FROM cahier_note_versions WHERE document_id=? AND version=? AND publication_id IS NOT NULL",
        [id, version],
      )
    )[0];
    if (!row) return null;
    const body = await blobs.open(row.storage_key);
    return body ? { name: row.filename, bytes: Number(row.bytes), body } : null;
  }

  async function publish(
    now: Date,
    mode: "manual" | "daily" = "manual",
  ): Promise<PublicationResult | null> {
    const today = localDate(now);
    const date = mode === "daily" ? dueDate(now) : today;
    const catchup = date !== today;
    const pending = catchup
      ? "publication_id IS NULL AND imported_at<=?"
      : "publication_id IS NULL";
    const cutoff = catchup
      ? [nextPublication(new Date(`${date}T12:00:00Z`))]
      : [];
    return db.transaction(async (transaction) => {
      const state = await lock(transaction);
      if (mode === "daily") {
        if (state.last_daily >= date) return null;
        await transaction.execute(
          "UPDATE cahier_note_state SET last_daily=? WHERE id=1",
          [date],
        );
      }
      const rows = await transaction.query<
        Pick<NoteVersion, "id" | "document_id" | "title" | "version">
      >(
        `SELECT id,document_id,title,version FROM cahier_note_versions WHERE ${pending} ORDER BY id`,
        cutoff,
      );
      if (!rows.length) return null;
      const notes = new Map<string, { firstVersion: number; title: string }>();
      for (const row of rows) {
        const prior = notes.get(row.document_id);
        notes.set(row.document_id, {
          firstVersion: prior?.firstVersion ?? Number(row.version),
          title: row.title,
        });
      }
      const changes = [...notes.values()];
      const added = changes.filter(
        ({ firstVersion }) => firstVersion === 1,
      ).length;
      const id = randomUUID();
      await transaction.execute(
        "INSERT INTO cahier_note_publications (id,date,created_at,mode,files,added,updated,preview,first_revision) VALUES (?,?,?,?,?,?,?,?,?)",
        [
          id,
          date,
          now.toISOString(),
          mode,
          changes.length,
          added,
          changes.length - added,
          JSON.stringify(changes.slice(0, 5).map(({ title }) => title)),
          rows[0].id,
        ],
      );
      await transaction.execute(
        `UPDATE cahier_note_versions SET publication_id=? WHERE ${pending}`,
        [id, ...cutoff],
      );
      return { id, date, count: rows.length };
    });
  }

  async function publications(): Promise<PublicationSummary[]> {
    const rows = await db.query<PublicationRow>(
      "SELECT id,date,created_at,mode,files,added,updated,preview FROM cahier_note_publications ORDER BY created_at DESC,first_revision DESC",
    );
    return rows.map((row) => ({
      ...row,
      source: "carnet",
      files: Number(row.files),
      added: Number(row.added),
      updated: Number(row.updated),
      preview: JSON.parse(row.preview),
      removed: 0,
      href: null,
    }));
  }

  async function publicationDetails(
    id: string,
    offset = 0,
  ): Promise<PublicationItems> {
    const rows = await db.query<ChangeRow>(
      "SELECT document_id,version,title,category,status FROM cahier_note_versions WHERE publication_id=? ORDER BY id",
      [id],
    );
    requireCorpus(rows.length > 0, "PUBLICATION_NOT_FOUND");
    const changes = versionChanges(rows);
    return {
      total: changes.length,
      items: changes.slice(offset, offset + 50).map((change) => ({
        id: change.id,
        title: change.title,
        path: "",
        kind: change.from_version === 1 ? "added" : "updated",
        version: change.to_version,
        previousVersion:
          change.from_version === 1 ? null : change.from_version - 1,
        href: `/documents/${change.id}?version=${change.to_version}`,
      })),
    };
  }

  async function exportNotes(now = new Date()): Promise<Response> {
    // Capture the published versions and publication metadata together. Only
    // original streams remain to be fetched after the response is returned.
    const { rows, publications } = await db.transaction(async (transaction) => {
      await lock(transaction);
      return {
        rows: await transaction.query<NoteVersion & { source_key: string }>(
          "SELECT v.*, n.source_key FROM cahier_note_versions v JOIN cahier_notes n ON n.id=v.document_id WHERE v.publication_id IS NOT NULL ORDER BY v.id",
        ),
        publications: await transaction.query<
          Pick<PublicationSummary, "id" | "date" | "created_at" | "mode">
        >(
          "SELECT id,date,created_at,mode FROM cahier_note_publications ORDER BY created_at DESC,first_revision DESC",
        ),
      };
    });
    const indexed = new Map<string, NoteVersion[]>();
    for (const row of rows) {
      if (!row.publication_id) continue;
      const versions = indexed.get(row.publication_id) || [];
      versions.push(row);
      indexed.set(row.publication_id, versions);
    }
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let cancelled = false;
    async function* archive() {
      yield `{"schemaVersion":1,"exportedAt":${JSON.stringify(now.toISOString())},"documents":[`;
      let comma = "";
      for (const row of rows) {
        const metadata = {
          sourceKey: row.source_key,
          sourceRevision:
            row.source_revision ||
            `portable:${row.document_id}:${row.version}:${row.hash}`,
          title: row.title,
          category: row.category,
          status: row.status,
          sourceDate: row.source_date,
          sourceUrl: row.source_url,
          origin: row.origin,
          filename: row.filename,
          importedAt: row.imported_at,
          publishedIn: row.publication_id,
        };
        yield comma + JSON.stringify(metadata).slice(0, -1) + ',"dataBase64":"';
        const body = await blobs.open(row.storage_key);
        requireCorpus(body, "DOCUMENT_NOT_FOUND");
        if (cancelled) {
          await body.cancel();
          return;
        }
        activeReader = body.getReader();
        try {
          yield* base64(activeReader);
        } finally {
          activeReader = undefined;
        }
        yield '"}';
        comma = ",";
      }
      yield '],"publications":[';
      comma = "";
      for (const publication of publications) {
        yield (
          comma +
          JSON.stringify({
            ...publication,
            changes: versionChanges(indexed.get(publication.id) ?? []),
          })
        );
        comma = ",";
      }
      yield "]}";
    }
    const iterator = archive();
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async pull(controller) {
          const { done, value } = await iterator.next();
          if (cancelled) return;
          if (done) controller.close();
          else controller.enqueue(encoder.encode(value));
        },
        async cancel() {
          cancelled = true;
          await activeReader?.cancel().catch(() => {});
          await iterator.return(undefined);
        },
      }),
      {
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition":
            'attachment; filename="cahier-de-corpus-archives.json"',
          "Cache-Control": "private, no-store",
        },
      },
    );
  }

  async function stats() {
    const [row] = await db.query<{
      documents: number;
      revisions: number;
      pending: number;
    }>(
      "SELECT count(DISTINCT CASE WHEN publication_id IS NOT NULL THEN document_id END) AS documents, count(*) AS revisions, count(CASE WHEN publication_id IS NULL THEN 1 END) AS pending FROM cahier_note_versions",
    );
    return {
      documents: Number(row.documents),
      revisions: Number(row.revisions),
      pending: Number(row.pending),
    };
  }

  return {
    initialize,
    repair,
    list,
    publishedPaths,
    document,
    download,
    import: importNotes,
    publish,
    publications,
    publicationDetails,
    export: exportNotes,
    stats,
    async pendingCount() {
      return (await stats()).pending;
    },
  };
}
