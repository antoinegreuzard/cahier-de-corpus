import { corpusUrl } from "../../shared/corpus.ts";
import type {
  PublicationItem,
  PublicationSummary,
} from "../../shared/types.ts";
import { requireCorpus } from "../corpus.ts";
import type { SqlDatabase, SqlExecutor } from "../portable-db/database.ts";
import { localDate } from "../schedule.ts";
import { lockedSetting, type PortableRun } from "./schema.ts";

type PublishedRun = Pick<PortableRun, "id" | "base_id"> & {
  published_at: string;
};
type Counts = {
  files: number;
  added: number;
  updated: number;
  removed: number;
};
type Event = Counts & {
  run_id: string;
  previous_id: string | null;
  preview: string;
};
type Change = {
  file_id: string;
  path: string;
  kind: PublicationItem["kind"];
  version_no: number;
  previous_version: number | null;
};

const changes = `
  SELECT e.file_id,e.path,e.version_no,b.version_no AS previous_version,
    CASE WHEN b.file_id IS NULL THEN 'added' ELSE 'updated' END AS kind,0 AS removed_order
  FROM cahier_entries e LEFT JOIN cahier_entries b ON b.file_id=e.file_id AND b.run_id=?
  WHERE e.run_id=? AND (b.file_id IS NULL OR b.path_hash<>e.path_hash
    OR COALESCE(b.content_hash,'')<>COALESCE(e.content_hash,''))
  UNION ALL
  SELECT b.file_id,b.path,b.version_no,b.version_no,'removed',1
  FROM cahier_entries b LEFT JOIN cahier_entries e ON e.file_id=b.file_id AND e.run_id=?
  WHERE b.run_id=? AND e.file_id IS NULL`;

async function precedingRun(tx: SqlExecutor, run: PublishedRun) {
  let base = run.base_id;
  while (base) {
    const [row] = await tx.query<Pick<PortableRun, "base_id" | "published_at">>(
      "SELECT base_id,published_at FROM cahier_runs WHERE id=?",
      [base],
    );
    if (!row) return null;
    if (row.published_at !== run.published_at) return base;
    base = row.base_id;
  }
  return null;
}

export function portablePublications(db: SqlDatabase) {
  // The caller holds the lock on the published head. Save even an empty event
  // so a metadata-only release does not need another diff when the journal opens.
  async function remember(tx: SqlExecutor, run: PublishedRun): Promise<Event> {
    const [saved] = await tx.query<Event>(
      "SELECT * FROM cahier_corpus_publications WHERE run_id=?",
      [run.id],
    );
    if (saved) return saved;

    const previous = await precedingRun(tx, run);
    const args = [previous, run.id, run.id, previous];
    const [counts] = await tx.query<Counts>(
      `SELECT (SELECT COUNT(*) FROM cahier_entries WHERE run_id=?) AS files,
        COALESCE(SUM(CASE WHEN kind='added' THEN 1 ELSE 0 END),0) AS added,
        COALESCE(SUM(CASE WHEN kind='updated' THEN 1 ELSE 0 END),0) AS updated,
        COALESCE(SUM(removed_order),0) AS removed
      FROM (${changes}) AS changes`,
      [run.id, ...args],
    );
    const { files, added, updated, removed } = counts;
    const preview = await tx.query<{ path: string }>(
      `SELECT path FROM (${changes}) AS changes ORDER BY removed_order,file_id LIMIT 6`,
      args,
    );
    const event = {
      run_id: run.id,
      previous_id: previous,
      files: Number(files),
      added: Number(added),
      updated: Number(updated),
      removed: Number(removed),
      preview: JSON.stringify(preview.map(({ path }) => path)),
    };
    await tx.execute(
      `INSERT INTO cahier_corpus_publications(run_id,previous_id,files,added,updated,removed,preview)
       VALUES (?,?,?,?,?,?,?)`,
      [
        run.id,
        previous,
        event.files,
        event.added,
        event.updated,
        event.removed,
        event.preview,
      ],
    );
    return event;
  }

  function backfill(run: PublishedRun) {
    // Older installations can resume the backfill one release at a time.
    return db.transaction(async (tx) => {
      await lockedSetting(tx, "published");
      return remember(tx, run);
    });
  }

  async function list(keep = ""): Promise<PublicationSummary[]> {
    const rows = await db.query<PublishedRun & (Event | { run_id: null })>(
      `SELECT r.id,r.base_id,r.published_at,p.*
      FROM cahier_runs r LEFT JOIN cahier_corpus_publications p ON p.run_id=r.id
      WHERE r.stage='published' ${keep ? "AND r.id=?" : ""}
      AND NOT EXISTS (
        SELECT 1 FROM cahier_runs later WHERE later.stage='published' AND later.published_at=r.published_at
        AND (later.created_at>r.created_at OR (later.created_at=r.created_at AND later.id>r.id))
      ) ORDER BY r.published_at DESC,r.created_at DESC,r.id DESC`,
      keep ? [keep] : [],
    );

    const summaries: PublicationSummary[] = [];
    for (const row of rows) {
      const event = row.run_id === null ? await backfill(row) : row;
      const added = Number(event.added);
      const updated = Number(event.updated);
      const removed = Number(event.removed);
      if (!added && !updated && !removed) continue;
      summaries.push({
        id: row.id,
        date: localDate(new Date(row.published_at)),
        created_at: row.published_at,
        source: "corpus",
        mode: "corpus",
        files: Number(event.files),
        added,
        updated,
        removed,
        preview: JSON.parse(event.preview) as string[],
        href: corpusUrl("", row.id),
      });
    }
    return summaries;
  }

  async function details(id: string, offset: number) {
    const [run] = await db.query<PublishedRun>(
      "SELECT id,base_id,published_at FROM cahier_runs WHERE id=? AND stage='published'",
      [id],
    );
    requireCorpus(run, "PUBLICATION_NOT_FOUND");
    const [saved] = await db.query<Event>(
      "SELECT * FROM cahier_corpus_publications WHERE run_id=?",
      [id],
    );
    const event = saved || (await backfill(run));
    const total =
      Number(event.added) + Number(event.updated) + Number(event.removed);
    if (offset >= total) return { items: [], total };
    const base = event.previous_id;
    const entries = await db.query<Change>(
      `SELECT file_id,path,kind,version_no,previous_version FROM (${changes}) AS changes
       ORDER BY removed_order,file_id LIMIT 50 OFFSET ?`,
      [base, id, id, base, offset],
    );
    return {
      items: entries.map((entry): PublicationItem => ({
        id: entry.file_id,
        title: entry.path.split("/").at(-1)!,
        path: entry.path,
        kind: entry.kind,
        version: Number(entry.version_no),
        previousVersion:
          entry.previous_version === null
            ? null
            : Number(entry.previous_version),
        href: corpusUrl(entry.path, entry.kind === "removed" ? base! : id),
      })),
      total,
    };
  }

  return { remember, list, details };
}
