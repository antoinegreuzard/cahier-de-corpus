import { fold } from "../../shared/search.ts";
import { boundedBody } from "../corpus-reader.ts";
import { sha } from "../corpus.ts";
import { extractHtmlIndex, extractLinks } from "../document-links.ts";
import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import { decodeText, isDamaged } from "../text-encoding.ts";
import { backgroundRepair } from "./repair.ts";
import { insertRows } from "./schema.ts";

export const PORTABLE_INDEX_LIMIT = 256 * 1024;
export const PORTABLE_INDEX_EXTENSIONS = [
  ".md",
  ".markdown",
  ".txt",
  ".csv",
  ".json",
  ".jsonl",
  ".html",
  ".htm",
];

const repairBatch = 32;
const termBatch = 1024;

export const terms = (text: string) => [
  ...new Set(fold(text).match(/[\p{L}\p{N}]+/gu) || []),
];

export function indexablePath(path: string) {
  const lower = path.toLowerCase();
  return PORTABLE_INDEX_EXTENSIONS.some((extension) =>
    lower.endsWith(extension),
  );
}

export function portableIndexKind(path: string) {
  return /\.html?$/i.test(path) ? 1 : 0;
}

// A document too complex to parse keeps its original and its searchable text.
function markdownLinks(text: string) {
  try {
    return extractLinks(text);
  } catch {
    console.error("READING_INDEX_LINK_EXTRACTION_FAILED");
    return [];
  }
}

export function readIndex(bytes: Uint8Array, kind: number, truncated: boolean) {
  const decoded = decodeText(bytes, truncated);
  const { text, links } =
    kind === 1
      ? extractHtmlIndex(decoded.text)
      : { text: decoded.text, links: markdownLinks(decoded.text) };
  return { text, links, damaged: isDamaged(decoded) };
}

/** An entry whose links could not be extracted before is completed later. */
export async function isIndexed(
  tx: SqlExecutor,
  digest: string,
  kind: number,
  { links }: ReturnType<typeof readIndex>,
) {
  for (const table of [
    "cahier_search_bodies",
    ...(links.length ? ["cahier_links"] : []),
  ])
    if (
      !(
        await tx.query(
          `SELECT 1 FROM ${table} WHERE content_hash=? AND kind=? LIMIT 1`,
          [digest, kind],
        )
      ).length
    )
      return false;
  return true;
}

async function markDamaged(tx: SqlExecutor, digest: string, kind: number) {
  await tx.execute(
    "INSERT INTO cahier_search_partial(content_hash,kind) VALUES (?,?)",
    [digest, kind],
  );
}

/**
 * Writes the terms of a content before `storeIndex`, which makes them count.
 * Each statement commits alone: libSQL ends a transaction that keeps other
 * writers waiting for a few seconds. An interrupted call can run again.
 */
export async function storeTerms(
  db: SqlDatabase,
  digest: string,
  kind: number,
  { text }: ReturnType<typeof readIndex>,
) {
  // Durable SQLite accepts 100 bindings, so a batch travels as one JSON value.
  const json = db.dialect === "sqlite";
  const ignore =
    db.dialect === "mariadb"
      ? "ON DUPLICATE KEY UPDATE kind=VALUES(kind)"
      : "ON CONFLICT DO NOTHING";
  async function each(
    hashes: string[],
    write: (batch: string[]) => Promise<unknown>,
  ) {
    for (let offset = 0; offset < hashes.length; offset += termBatch) {
      const batch = hashes.slice(offset, offset + termBatch);
      // A connection to MariaDB keeps every distinct statement in memory.
      // Repeating a term leaves few sizes.
      if (!json)
        while (!Number.isInteger(Math.log2(batch.length))) batch.push(batch[0]);
      await write(batch);
    }
  }
  // Instances that index at the same time take the rows in the same order.
  const hashes = terms(text).map(sha).sort();
  await each(hashes, (batch) =>
    json
      ? db.execute(
          `INSERT INTO cahier_search_terms(term_hash,content_hash,kind)
           SELECT value,?,? FROM json_each(?) WHERE true ${ignore}`,
          [digest, kind, JSON.stringify(batch)],
        )
      : db.execute(
          `INSERT INTO cahier_search_terms(term_hash,content_hash,kind)
           VALUES ${batch.map(() => "(?,?,?)").join(",")} ${ignore}`,
          batch.flatMap((hash) => [hash, digest, kind]),
        ),
  );
  const [indexed] = await db.query(
    "SELECT 1 FROM cahier_search_bodies WHERE content_hash=? AND kind=?",
    [digest, kind],
  );
  if (!indexed) return;
  // An earlier reading of the same content may have found other terms.
  const current = new Set(hashes);
  const stored = await db.query<{ term_hash: string }>(
    "SELECT term_hash FROM cahier_search_terms WHERE content_hash=? AND kind=?",
    [digest, kind],
  );
  await each(
    stored
      .map(({ term_hash }) => term_hash)
      .filter((hash) => !current.has(hash))
      .sort(),
    (batch) =>
      db.execute(
        `DELETE FROM cahier_search_terms WHERE content_hash=? AND kind=? AND term_hash IN (${
          json
            ? "SELECT value FROM json_each(?)"
            : batch.map(() => "?").join(",")
        })`,
        [digest, kind, ...(json ? [JSON.stringify(batch)] : batch)],
      ),
  );
}

/** Completes the index of a content whose terms are stored. */
export async function storeIndex(
  tx: SqlExecutor,
  digest: string,
  kind: number,
  { text, links, damaged }: ReturnType<typeof readIndex>,
) {
  for (const table of [
    "cahier_search_bodies",
    "cahier_search_partial",
    "cahier_links",
  ])
    await tx.execute(`DELETE FROM ${table} WHERE content_hash=? AND kind=?`, [
      digest,
      kind,
    ]);
  await tx.execute(
    "INSERT INTO cahier_search_bodies(content_hash,kind,body) VALUES (?,?,?)",
    [digest, kind, text],
  );
  await insertRows(
    tx,
    "INSERT INTO cahier_links(content_hash,kind,link_hash,href)",
    links.map((href) => [digest, kind, sha(href), href]),
  );
  if (damaged) await markDamaged(tx, digest, kind);
}

/**
 * Earlier versions read every text as UTF-8. The characters they left, U+FFFD
 * or U+0000, reveal the contents to index again, once, from the retained
 * originals.
 */
export function portableIndexRepair(
  db: SqlDatabase,
  open: (
    key: string,
    range: { offset: number; length: number },
  ) => Promise<ReadableStream<Uint8Array> | null>,
) {
  const tables = ["cahier_search_bodies", "cahier_search"];
  // PostgreSQL never stored U+0000. SQLite patterns stop at that character.
  const marks = db.dialect === "postgres" ? ["\ufffd"] : ["\ufffd", "\0"];
  const contains = {
    postgres: "POSITION(? IN body)>0",
    mariadb: "INSTR(body COLLATE utf8mb4_bin,?)>0",
    sqlite: "INSTR(body,?)>0",
  }[db.dialect];
  const misread = `(${marks.map(() => contains).join(" OR ")})`;

  async function needed() {
    for (const table of tables)
      if ((await db.query(`SELECT content_hash FROM ${table} LIMIT 1`)).length)
        return true;
    return false;
  }

  type Copy = { path: string; storage_key: string; byte_count: number };
  // No index leads from a content to its copies. A batch shares one search
  // through the entries of every published version.
  async function next(after: string) {
    const found = new Set<string>();
    for (const table of tables)
      for (const { content_hash } of await db.query<{ content_hash: string }>(
        `SELECT content_hash FROM ${table} WHERE content_hash>? AND ${misread}
         ORDER BY content_hash LIMIT ${repairBatch}`,
        [after, ...marks],
      ))
        found.add(content_hash);
    const items = [...found]
      .sort()
      .slice(0, repairBatch)
      .map((key) => ({ key, copies: [] as Copy[] }));
    if (!items.length) return items;
    const byContent = new Map(items.map((item) => [item.key, item.copies]));
    for (const { content_hash, ...copy } of await copiesOf([
      ...byContent.keys(),
    ]))
      byContent.get(content_hash)!.push(copy);
    return items;
  }

  async function copiesOf(digests: string[]) {
    const copies = await db.query<Copy & { content_hash: string }>(
      `SELECT DISTINCT e.content_hash,e.path,e.storage_key,e.byte_count
       FROM cahier_entries e JOIN cahier_corpus_objects o ON o.storage_key=e.storage_key
       WHERE e.content_hash IN (${digests.map(() => "?").join(",")}) AND o.state='ready'`,
      digests,
    );
    return copies.filter(({ path }) => indexablePath(path));
  }

  async function read({ key, copies }: { key: string; copies: Copy[] }) {
    const indexes = new Map<number, ReturnType<typeof readIndex>>();
    // Its originals are all gone, as the search of the batch showed.
    if (!copies.length) return indexes;
    const tried = new Set<string>();
    // A copy may have been deleted since the batch was chosen, and another one
    // received.
    for (const search of [() => copies, () => copiesOf([key])]) {
      const current = await search();
      for (const { storage_key, byte_count } of current) {
        if (tried.has(storage_key)) continue;
        tried.add(storage_key);
        const size = Number(byte_count);
        const length = Math.min(size, PORTABLE_INDEX_LIMIT);
        const body = await open(storage_key, { offset: 0, length });
        if (!body) continue;
        const bytes = await boundedBody(body, length);
        for (const kind of new Set(
          current.map(({ path }) => portableIndexKind(path)),
        ))
          indexes.set(kind, readIndex(bytes, kind, size > length));
        return indexes;
      }
    }
    return indexes;
  }

  async function stage(
    { key: digest }: { key: string },
    indexes: Awaited<ReturnType<typeof read>>,
  ) {
    for (const [kind, index] of indexes)
      await storeTerms(db, digest, kind, index);
  }

  async function apply(
    tx: SqlExecutor,
    { key: digest }: { key: string },
    indexes: Awaited<ReturnType<typeof read>> | null,
  ) {
    for (const [kind, index] of indexes || [])
      await storeIndex(tx, digest, kind, index);
    if (indexes?.size) return;
    // Without the original, the misread text stays, marked incomplete.
    await tx.execute("DELETE FROM cahier_search_partial WHERE content_hash=?", [
      digest,
    ]);
    for (const kind of [0, 1]) await markDamaged(tx, digest, kind);
  }

  return backgroundRepair(db, {
    name: "searchText",
    done: "utf-16",
    needed,
    next,
    prepare: read,
    stage,
    apply,
  });
}
