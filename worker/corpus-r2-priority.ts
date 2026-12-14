import type { Store } from "../server/archive.ts";

const eligibleReleaseEntries = `e.run_id=? AND e.sha256 IS NOT NULL
  AND NOT (instr(e.path,'/')=0 AND lower(e.path) LIKE '%.zip')
  AND NOT EXISTS (SELECT 1 FROM corpus_pruned_content p WHERE p.sha256=e.sha256)`;

type Location = { key: string; bytes: number };
type Inventory = {
  contents: number;
  verified: number;
  remaining: number;
  unavailable: number;
  bytesToCopy: number;
};

export function createCorpusR2Priority(store: Store) {
  const cursor = (runId: string) => `corpusR2PublishedCursor:${runId}`;
  const next = store.db.prepare<Location>(
    `SELECT s.key,s.bytes FROM corpus_entries e
     JOIN corpus_blobs s ON s.key='sha256/'||e.sha256
     WHERE ${eligibleReleaseEntries} AND e.sha256>?
       AND NOT EXISTS (SELECT 1 FROM corpus_r2_objects r WHERE r.key=s.key AND r.bytes=s.bytes)
     GROUP BY e.sha256
     HAVING s.bytes=min(json_extract(e.metadata,'$.bytes'))
        AND s.bytes=max(json_extract(e.metadata,'$.bytes'))
     ORDER BY e.sha256 LIMIT 1`,
  );
  const totals = store.db.prepare<Inventory>(
    `WITH contents AS (
       SELECT 'sha256/'||e.sha256 key, min(json_extract(e.metadata,'$.bytes')) bytes,
          max(json_extract(e.metadata,'$.bytes')) max_bytes
       FROM corpus_entries e WHERE ${eligibleReleaseEntries} GROUP BY e.sha256
     ), locations AS (
       SELECT c.bytes,
         coalesce(r.bytes=c.bytes AND c.bytes=c.max_bytes,0) verified,
         coalesce(s.bytes=c.bytes AND c.bytes=c.max_bytes,0) local
       FROM contents c
       LEFT JOIN corpus_blobs s ON s.key=c.key
       LEFT JOIN corpus_r2_objects r ON r.key=c.key
     )
     SELECT count(*) contents, coalesce(sum(verified),0) verified,
       coalesce(sum(NOT verified),0) remaining,
       coalesce(sum(NOT verified AND NOT local),0) unavailable,
       coalesce(sum(CASE WHEN local AND NOT verified THEN bytes ELSE 0 END),0) bytesToCopy
     FROM locations`,
  );

  return {
    candidate(runId: string) {
      const after = store.getSetting(cursor(runId)) ?? "";
      return (
        next.get(runId, after) ?? (after ? next.get(runId, "") : undefined)
      );
    },
    remember(runId: string, key: string) {
      store.setSetting(cursor(runId), key.slice("sha256/".length));
    },
    inventory(runId: string) {
      return totals.get(runId)!;
    },
  };
}
