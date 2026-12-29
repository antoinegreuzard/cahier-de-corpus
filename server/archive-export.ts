import type { Store } from "./archive.ts";
import type { Database } from "./database.ts";
import type {
  Revision,
  Publication,
  PublicationChange,
} from "../shared/types.ts";

function* original(db: Database, revision: number): Generator<Buffer> {
  let position = -1;
  while (true) {
    const chunk = db
      .prepare<{ position: number; data: Uint8Array | ArrayBuffer }>(
        "SELECT position,data FROM revision_chunks WHERE revision_id=? AND position>? ORDER BY position LIMIT 1",
      )
      .get(revision, position);
    if (!chunk) break;
    position = chunk.position;
    yield Buffer.from(new Uint8Array(chunk.data));
  }
  if (position !== -1) return;
  // Legacy originals predate chunk storage. Read them in bounded SQLite slices.
  for (let offset = 1; ; offset += 196608) {
    const row = db
      .prepare<{ data: Uint8Array | ArrayBuffer | null }>(
        "SELECT substr(blob,?,196608) data FROM revisions WHERE id=?",
      )
      .get(offset, revision);
    if (!row?.data?.byteLength) break;
    yield Buffer.from(new Uint8Array(row.data));
  }
}
function* base64(chunks: Iterable<Buffer>) {
  let carry = Buffer.alloc(0);
  for (const chunk of chunks) {
    const bytes: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const end = bytes.length - (bytes.length % 3);
    if (end) yield bytes.subarray(0, end).toString("base64");
    carry = Buffer.from(bytes.subarray(end));
  }
  if (carry.length) yield carry.toString("base64");
}

/** Produces each part only when the reader asks for it. */
export function textStream(parts: Generator<string>) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const { done, value } = parts.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    cancel() {
      parts.return(undefined);
    },
  });
}

// Keyset pagination and immutable published revisions provide a stable cutoff
// without holding a database transaction open while the client downloads.
export function* archiveExport(store: Store, now: Date): Generator<string> {
  const db = store.db;
  const revisionCutoff = db
    .prepare<{ n: number }>(
      "SELECT coalesce(max(id),0) n FROM revisions WHERE publication_id IS NOT NULL",
    )
    .get()!.n;
  const publicationCutoff = db
    .prepare<{ n: number }>("SELECT coalesce(max(rowid),0) n FROM publications")
    .get()!.n;
  const instance = store.getSetting("instanceId");
  yield (
    JSON.stringify({
      schemaVersion: 1,
      exportedAt: now.toISOString(),
    }).slice(0, -1) + ',"documents":['
  );
  let previous = 0,
    comma = "";
  while (true) {
    const row = db
      .prepare<Revision & { source_key: string }>(
        `SELECT r.id,r.version,r.title,r.category,r.status,r.source_date,r.source_url,r.origin,r.filename,r.imported_at,r.publication_id,r.source_revision,d.source_key FROM revisions r JOIN documents d ON d.id=r.document_id WHERE r.id>? AND r.id<=? AND r.publication_id IS NOT NULL ORDER BY r.id LIMIT 1`,
      )
      .get(previous, revisionCutoff);
    if (!row) break;
    previous = row.id;
    const metadata = {
      sourceKey: row.source_key,
      sourceRevision: row.source_revision || `${instance}:${row.version}`,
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
    yield* base64(original(db, row.id));
    yield '"}';
    comma = ",";
  }
  yield '],"publications":[';
  let ordinal = publicationCutoff + 1;
  comma = "";
  while (true) {
    const publication = db
      .prepare<Omit<Publication, "changes"> & { ordinal: number }>(
        "SELECT rowid ordinal,id,date,created_at,mode FROM publications WHERE rowid<? AND rowid<=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(ordinal, publicationCutoff);
    if (!publication) break;
    ordinal = publication.ordinal;
    const { ordinal: _ordinal, ...metadata } = publication;
    yield comma + JSON.stringify(metadata).slice(0, -1) + ',"changes":[';
    let document = "",
      changeComma = "";
    while (true) {
      const change = db
        .prepare<PublicationChange>(
          `SELECT document_id id,title,category,status,min(version) from_version,max(version) to_version,count(*) revisions FROM revisions WHERE publication_id=? AND id<=? AND document_id>? GROUP BY document_id ORDER BY document_id LIMIT 1`,
        )
        .get(publication.id, revisionCutoff, document);
      if (!change) break;
      document = change.id;
      yield changeComma + JSON.stringify(change);
      changeComma = ",";
    }
    yield "]}";
    comma = ",";
  }
  yield "]}";
}
