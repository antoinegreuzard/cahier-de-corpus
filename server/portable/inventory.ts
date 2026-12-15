import {
  checkedInventory,
  type InventoryFolder,
  type PagedInventory,
} from "../corpus-sources/source.ts";
import { CORPUS_MANIFEST_LIMIT, requireCorpus, sha } from "../corpus.ts";
import type { SqlExecutor } from "../portable-db/database.ts";
import { insertRows, type ManifestSource } from "./schema.ts";

type ScanFolder = {
  item_key: string;
  kind: "folder" | "scanned";
  metadata: string;
  page_cursor: string | null;
};

type ScanRow = [string, string, string | null, string, string];

function folderRow(run: string, folder: InventoryFolder): ScanRow {
  return [
    run,
    sha(JSON.stringify(["folder", folder.id])),
    sha(folder.path.slice(0, -1).normalize("NFC")),
    "folder",
    JSON.stringify(folder),
  ];
}

export async function advanceInventory(
  db: SqlExecutor,
  inventory: PagedInventory,
  run: string,
  commit: (persist: (tx: SqlExecutor) => Promise<void>) => Promise<void>,
): Promise<ManifestSource[] | null> {
  const [next] = await db.query<ScanFolder>(
    `SELECT item_key,kind,metadata,page_cursor FROM cahier_inventory_scan
     WHERE run_id=? AND kind IN ('folder','scanned') ORDER BY kind,item_key LIMIT 1`,
    [run],
  );
  const insert =
    "INSERT INTO cahier_inventory_scan(run_id,item_key,path_hash,kind,metadata)";
  if (!next) {
    const root = await inventory.root();
    await commit(async (tx) => {
      await insertRows(tx, insert, [
        folderRow(run, root),
        [
          run,
          "summary",
          null,
          "summary",
          JSON.stringify({ paths: 0, cursors: 0, bytes: 1 }),
        ],
      ]);
    });
    return null;
  }
  if (next.kind === "scanned")
    return (
      await db.query<{ metadata: string }>(
        "SELECT metadata FROM cahier_inventory_scan WHERE run_id=? AND kind='file'",
        [run],
      )
    ).map(({ metadata }) => JSON.parse(metadata) as ManifestSource);

  const folder = JSON.parse(next.metadata) as InventoryFolder;
  const page = await inventory.page(folder, next.page_cursor || undefined);
  const additions = page.folders.map((child) => folderRow(run, child));
  let bytes = 0;
  for (const entry of checkedInventory(page.entries)) {
    const metadata = JSON.stringify(entry);
    bytes += Buffer.byteLength(metadata) + 1;
    additions.push([
      run,
      sha(JSON.stringify(["file", entry.id])),
      sha(entry.path.normalize("NFC")),
      "file",
      metadata,
    ]);
  }
  const cursorKey = page.next
    ? sha(JSON.stringify(["cursor", folder.id, page.next]))
    : null;
  if (cursorKey) additions.push([run, cursorKey, null, "cursor", ""]);
  await commit(async (tx) => {
    const [summary] = await tx.query<{ metadata: string }>(
      "SELECT metadata FROM cahier_inventory_scan WHERE run_id=? AND item_key='summary'",
      [run],
    );
    const count = JSON.parse(summary.metadata) as {
      paths: number;
      cursors: number;
      bytes: number;
    };
    count.paths += page.entries.length + page.folders.length;
    count.cursors += Number(Boolean(page.next));
    count.bytes += bytes;
    requireCorpus(
      count.paths <= 20_000,
      "CORPUS_SOURCE_DUPLICATE_OR_TOO_MANY_PATHS",
    );
    requireCorpus(
      count.cursors <= 20_000,
      "CORPUS_SOURCE_INCOMPLETE_INVENTORY",
    );
    requireCorpus(
      count.bytes <= CORPUS_MANIFEST_LIMIT,
      "CORPUS_MANIFEST_TOO_LARGE",
    );
    const keys = new Set<string>();
    const pathsSeen = new Set<string>();
    for (const [, itemKey, pathHash, kind] of additions) {
      const code =
        kind === "cursor"
          ? "CORPUS_SOURCE_INCOMPLETE_INVENTORY"
          : "CORPUS_SOURCE_DUPLICATE_ID_OR_PATH";
      requireCorpus(
        !keys.has(itemKey) && (pathHash === null || !pathsSeen.has(pathHash)),
        code,
      );
      keys.add(itemKey);
      if (pathHash !== null) pathsSeen.add(pathHash);
    }
    // Check compatibility across SQL engines before relying on unique constraints.
    for (let offset = 0; offset < additions.length; offset += 40) {
      const batch = additions.slice(offset, offset + 40);
      const placeholders = batch.map(() => "?").join(",");
      const duplicates = await tx.query<{ item: string }>(
        `SELECT item_key AS item FROM cahier_inventory_scan
          WHERE run_id=? AND item_key IN (${placeholders})
          UNION ALL SELECT path_hash AS item FROM cahier_inventory_scan
          WHERE run_id=? AND path_hash IN (${placeholders}) LIMIT 1`,
        [
          run,
          ...batch.map((row) => row[1]),
          run,
          ...batch.map((row) => row[2]),
        ],
      );
      requireCorpus(
        !duplicates.length,
        duplicates[0]?.item === cursorKey
          ? "CORPUS_SOURCE_INCOMPLETE_INVENTORY"
          : "CORPUS_SOURCE_DUPLICATE_ID_OR_PATH",
      );
    }
    await insertRows(tx, insert, additions);
    await tx.execute(
      "UPDATE cahier_inventory_scan SET kind=?,page_cursor=? WHERE run_id=? AND item_key=?",
      [page.next ? "folder" : "scanned", page.next || null, run, next.item_key],
    );
    await tx.execute(
      "UPDATE cahier_inventory_scan SET metadata=? WHERE run_id=? AND item_key='summary'",
      [JSON.stringify(count), run],
    );
  });
  return null;
}

export async function discardInventory(tx: SqlExecutor, run?: string) {
  if (run)
    await tx.execute("DELETE FROM cahier_inventory_scan WHERE run_id=?", [run]);
  else await tx.execute("DELETE FROM cahier_inventory_scan");
}
