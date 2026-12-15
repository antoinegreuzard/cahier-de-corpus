import { createHash, randomUUID } from "node:crypto";
import { fileFormat, fold } from "../../shared/search.ts";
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
import type { PortableBlobStore } from "./blobs.ts";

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
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const excerpt = (text: string) =>
  text
    .replace(/^#+\s.*$/gm, "")
    .replace(/[*_`#]/g, "")
    .trim()
    .slice(0, 240);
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

export function createPortableNotes(db: SqlDatabase, blobs: PortableBlobStore) {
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
    return body ? new Response(body).text() : "";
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
    const validated = records.map(validateRecord);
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
                "SELECT 1 FROM cahier_note_versions WHERE document_id=? AND hash IN (?,?) LIMIT 1",
                [id, record.hash, record.equivalentHash()],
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
          await transaction.execute(
            `INSERT INTO cahier_note_versions (id,document_id,version,title,category,status,source_date,source_url,origin,filename,hash,imported_at,source_revision,source_revision_hash,storage_key,bytes,excerpt)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [
              revision++,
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
  } = {}): Promise<DocumentSummary[]> {
    const rows = await db.query<NoteVersion & { source_key: string }>(
      `SELECT v.*, n.source_key FROM cahier_note_versions v JOIN cahier_notes n ON n.id=v.document_id
       WHERE v.version=(SELECT max(p.version) FROM cahier_note_versions p WHERE p.document_id=v.document_id ${pending ? "" : "AND p.publication_id IS NOT NULL"})
       ORDER BY coalesce(v.source_date,v.imported_at) DESC, v.id DESC`,
    );
    const terms = fold(q).split(/\s+/).filter(Boolean);
    const results: DocumentSummary[] = [];
    for (const row of rows) {
      if (
        (category && row.category !== category) ||
        !row.source_key.startsWith(folder) ||
        (format && fileFormat(row.source_key) !== format)
      )
        continue;
      const {
        id,
        document_id,
        source_revision: _revision,
        source_revision_hash: _hash,
        storage_key: _key,
        ...summary
      } = row;
      if (terms.length) {
        const searchable = fold(
          `${row.title} ${await readText(row)} ${row.filename}`,
        );
        if (!terms.every((term) => searchable.includes(term))) continue;
      }
      results.push({
        ...summary,
        id: document_id,
        revision_id: Number(id),
        version: Number(row.version),
        bytes: Number(row.bytes),
      });
    }
    return results;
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
      id: Number(row.id),
      version: Number(row.version),
      bytes: Number(row.bytes),
      body: await readText(row),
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
