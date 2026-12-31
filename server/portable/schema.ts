import type {
  SqlDatabase,
  SqlDialect,
  SqlExecutor,
  SqlValue,
} from "../portable-db/database.ts";

const jsonBatchBytes = 512 * 1024;

export type ManifestSource = {
  id: string;
  path: string;
  revision: string | null;
  modifiedAt: string | null;
  mime: string | null;
  bytes: number | null;
};

export type PortableRun = {
  id: string;
  base_id: string | null;
  inventory_hash: string | null;
  stage: "queued" | "staging" | "sealing" | "ready" | "published" | "failed";
  created_at: string;
  release_at: string | null;
  published_at: string | null;
  error_code: string | null;
  claim_id: string | null;
  claim_until: string | null;
};

export type PortableEntry = {
  file_id: string;
  path: string;
  metadata: string;
  fingerprint: string;
  version_no: number;
  content_hash: string | null;
  storage_key: string | null;
  byte_count: number | null;
};

async function migrateMariaDbText(db: SqlDatabase) {
  const marker = "mariaDbUtf8Text";
  if (await setting(db, marker)) return;
  const textColumns: [string, Record<string, string>][] = [
    ["cahier_config", { value: "LONGTEXT" }],
    ["cahier_entries", { path: "LONGTEXT", metadata: "LONGTEXT" }],
    ["cahier_corpus_publications", { preview: "LONGTEXT" }],
    ["cahier_search", { body: "LONGTEXT" }],
    ["cahier_search_bodies", { body: "LONGTEXT" }],
    ["cahier_links", { href: "LONGTEXT" }],
    ["cahier_grants", { label: "VARCHAR(100)" }],
  ];
  for (const [table, columns] of textColumns) {
    const fields = await db.query<{ Field: string; Collation: string | null }>(
      `SHOW FULL COLUMNS FROM ${table}`,
    );
    const replacements: string[] = [];
    for (const [name, type] of Object.entries(columns)) {
      const field = fields.find(({ Field }) => Field === name);
      if (!field?.Collation?.startsWith("utf8mb4_"))
        replacements.push(
          `MODIFY COLUMN ${name} ${type} CHARACTER SET utf8mb4 NOT NULL`,
        );
    }
    if (replacements.length)
      await db.execute(`ALTER TABLE ${table} ${replacements.join(",")}`);
  }
  await setSetting(db, marker, "1");
}

export async function initializePortableSchema(db: SqlDatabase) {
  const text = db.dialect === "mariadb" ? "LONGTEXT" : "TEXT";
  const schemas = [
    `CREATE TABLE IF NOT EXISTS cahier_config (
      name VARCHAR(64) PRIMARY KEY, value ${text} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_runs (
      id VARCHAR(64) PRIMARY KEY, base_id VARCHAR(64), inventory_hash VARCHAR(64),
      stage VARCHAR(16) NOT NULL, created_at VARCHAR(24) NOT NULL, release_at VARCHAR(24),
      published_at VARCHAR(24), error_code VARCHAR(96), claim_id VARCHAR(64), claim_until VARCHAR(24))`,
    `CREATE TABLE IF NOT EXISTS cahier_entries (
      run_id VARCHAR(64) NOT NULL, file_id VARCHAR(80) NOT NULL, path_hash VARCHAR(64) NOT NULL,
      path ${text} NOT NULL, metadata ${text} NOT NULL, fingerprint VARCHAR(64) NOT NULL,
      version_no INTEGER NOT NULL, content_hash VARCHAR(64), storage_key VARCHAR(180), byte_count INTEGER,
      PRIMARY KEY (run_id,file_id), UNIQUE (run_id,path_hash))`,
    `CREATE TABLE IF NOT EXISTS cahier_inventory_scan (
      run_id VARCHAR(64) NOT NULL, item_key VARCHAR(64) NOT NULL, path_hash VARCHAR(64),
      kind VARCHAR(8) NOT NULL, metadata ${text} NOT NULL, page_cursor ${text},
      PRIMARY KEY (run_id,item_key), UNIQUE (run_id,path_hash))`,
    `CREATE TABLE IF NOT EXISTS cahier_corpus_publications (
      run_id VARCHAR(64) PRIMARY KEY, previous_id VARCHAR(64),
      files INTEGER NOT NULL, added INTEGER NOT NULL, updated INTEGER NOT NULL, removed INTEGER NOT NULL,
      preview ${text} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_search (
      content_hash VARCHAR(64) PRIMARY KEY, body ${text} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_terms (
      term_hash VARCHAR(64) NOT NULL, content_hash VARCHAR(64) NOT NULL, PRIMARY KEY (term_hash,content_hash))`,
    `CREATE TABLE IF NOT EXISTS cahier_search_bodies (
      content_hash VARCHAR(64) NOT NULL, kind INTEGER NOT NULL, body ${text} NOT NULL,
      PRIMARY KEY (content_hash,kind))`,
    `CREATE TABLE IF NOT EXISTS cahier_search_terms (
      term_hash VARCHAR(64) NOT NULL, content_hash VARCHAR(64) NOT NULL, kind INTEGER NOT NULL,
      PRIMARY KEY (term_hash,content_hash,kind))`,
    // Contents whose text could not be read without loss.
    `CREATE TABLE IF NOT EXISTS cahier_search_partial (
      content_hash VARCHAR(64) NOT NULL, kind INTEGER NOT NULL, PRIMARY KEY (content_hash,kind))`,
    `CREATE TABLE IF NOT EXISTS cahier_links (
      content_hash VARCHAR(64) NOT NULL, kind INTEGER NOT NULL, link_hash VARCHAR(64) NOT NULL,
      href ${text} NOT NULL, PRIMARY KEY (content_hash,kind,link_hash))`,
    `CREATE TABLE IF NOT EXISTS cahier_grants (
      id VARCHAR(64) PRIMARY KEY, label VARCHAR(100) NOT NULL, key_hash VARCHAR(64) NOT NULL UNIQUE,
      created_at VARCHAR(24) NOT NULL, last_used_at VARCHAR(24), revoked_at VARCHAR(24))`,
    `CREATE TABLE IF NOT EXISTS cahier_sessions (
      id VARCHAR(64) PRIMARY KEY, role VARCHAR(16) NOT NULL, expires_at VARCHAR(24) NOT NULL,
      credential_epoch VARCHAR(64) NOT NULL, grant_id VARCHAR(64))`,
    `CREATE TABLE IF NOT EXISTS cahier_parts (
      run_id VARCHAR(64) NOT NULL, file_id VARCHAR(80) NOT NULL, part_no INTEGER NOT NULL,
      content_hash VARCHAR(64) NOT NULL, storage_key VARCHAR(180) NOT NULL, byte_count INTEGER NOT NULL,
      PRIMARY KEY (run_id,file_id,part_no))`,
    `CREATE TABLE IF NOT EXISTS cahier_rate (
      bucket VARCHAR(64) PRIMARY KEY, hits INTEGER NOT NULL, expires_at VARCHAR(24) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_corpus_objects (
      storage_key VARCHAR(180) PRIMARY KEY, byte_count INTEGER NOT NULL,
      state VARCHAR(16) NOT NULL, until_at VARCHAR(24), created_at VARCHAR(24) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_corpus_pins (
      id VARCHAR(64) PRIMARY KEY, storage_key VARCHAR(180) NOT NULL, expires_at VARCHAR(24) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_streams (
      id VARCHAR(64) PRIMARY KEY, bucket VARCHAR(80) NOT NULL, expires_at VARCHAR(24) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS cahier_corpus_usage (
      id INTEGER PRIMARY KEY, stored BIGINT NOT NULL, reserved BIGINT NOT NULL)`,
  ];
  let collation = "";
  for (const statement of schemas) {
    await db.execute(
      db.dialect === "mariadb"
        ? `${statement} DEFAULT CHARACTER SET utf8mb4${collation}`
        : statement,
    );
    // The default collation of a server changes with its version. A table added
    // by an update must still compare with those created before.
    if (
      db.dialect === "mariadb" &&
      statement.includes("EXISTS cahier_entries ")
    ) {
      const fields = await db.query<{
        Field: string;
        Collation: string | null;
      }>("SHOW FULL COLUMNS FROM cahier_entries");
      const current = fields.find(
        ({ Field }) => Field === "content_hash",
      )?.Collation;
      if (current?.startsWith("utf8mb4_")) collation = ` COLLATE ${current}`;
    }
  }
  await db.execute(
    "CREATE INDEX IF NOT EXISTS cahier_entries_history ON cahier_entries(file_id,version_no)",
  );
  for (const [table, index, columns] of [
    [
      "cahier_runs",
      "cahier_published_runs",
      "stage,published_at,created_at,id",
    ],
    ["cahier_entries", "cahier_entry_storage", "storage_key"],
    ["cahier_inventory_scan", "cahier_scan_pending", "run_id,kind,item_key"],
    ["cahier_parts", "cahier_part_storage", "storage_key"],
    ["cahier_corpus_objects", "cahier_object_due", "state,until_at"],
    ["cahier_corpus_pins", "cahier_pin_storage", "storage_key,expires_at"],
    ["cahier_corpus_pins", "cahier_pin_due", "expires_at"],
  ])
    await db.execute(
      `CREATE INDEX IF NOT EXISTS ${index} ON ${table}(${columns})`,
    );
  for (const name of [
    "active",
    "head",
    "published",
    "source",
    "lastDailySync",
    "home",
    "schemaVersion",
    "oneDrive",
    "oneDriveAuthorization",
    "retry",
    "storageReady",
    "storageDirty",
    "storageDemand",
    "storagePruned",
    "collectorActivity",
    "mariaDbUtf8Text",
    "streams",
    "failedRun",
    "searchText",
    "noteText",
  ]) {
    const statement =
      db.dialect === "mariadb"
        ? "INSERT IGNORE INTO cahier_config(name,value) VALUES (?,?)"
        : "INSERT INTO cahier_config(name,value) VALUES (?,?) ON CONFLICT(name) DO NOTHING";
    await db.execute(statement, [name, name === "schemaVersion" ? "1" : ""]);
  }
  if ((await setting(db, "schemaVersion")) !== "1")
    throw new Error("CAHIER_SCHEMA_VERSION_UNSUPPORTED");
  if (db.dialect === "mariadb") await migrateMariaDbText(db);
}

export async function setting(db: SqlExecutor, name: string) {
  return (
    (
      await db.query<{ value: string }>(
        "SELECT value FROM cahier_config WHERE name=?",
        [name],
      )
    )[0]?.value || ""
  );
}

export async function setSetting(db: SqlExecutor, name: string, value: string) {
  await db.execute("UPDATE cahier_config SET value=? WHERE name=?", [
    value,
    name,
  ]);
}

/**
 * MariaDB fixes what a transaction sees at its first read. Taking every lock
 * before it shows what the previous holders of those locks committed.
 */
export async function lockSettings(db: SqlExecutor, ...names: string[]) {
  for (const name of names)
    await db.execute("UPDATE cahier_config SET value=value WHERE name=?", [
      name,
    ]);
}

export async function lockedSetting(db: SqlExecutor, name: string) {
  await lockSettings(db, name);
  return setting(db, name);
}

/** A pattern match that never takes one character for another. */
export const exactLike = (db: SqlDatabase, column: string) =>
  db.dialect === "mariadb"
    ? `${column} COLLATE utf8mb4_bin LIKE ?`
    : `${column} LIKE ?`;

export async function insertRows(
  db: SqlExecutor,
  statement: string,
  rows: SqlValue[][],
) {
  for (let offset = 0; offset < rows.length; offset += 8) {
    const batch = rows.slice(offset, offset + 8);
    const bindings = batch
      .map((row) => `(${row.map(() => "?").join(",")})`)
      .join(",");
    await db.execute(`${statement} VALUES ${bindings}`, batch.flat());
  }
}

/**
 * Inserts many rows with few statements, for a transaction that keeps other
 * writers waiting: libSQL ends it after a few seconds.
 */
export async function insertManyRows(
  db: SqlExecutor,
  dialect: SqlDialect,
  statement: string,
  rows: (string | number | null)[][],
) {
  if (!rows.length) return;
  if (dialect !== "sqlite") {
    // A connection to MariaDB keeps every distinct statement in memory. Powers
    // of two leave few sizes.
    let size = 256;
    for (let offset = 0; offset < rows.length; offset += size) {
      while (size > rows.length - offset) size /= 2;
      const batch = rows.slice(offset, offset + size);
      const bindings = `(${batch[0].map(() => "?").join(",")})`;
      await db.execute(
        `${statement} VALUES ${batch.map(() => bindings).join(",")}`,
        batch.flat(),
      );
    }
    return;
  }
  // Durable SQLite accepts 100 bindings and values of 2 MB, so a batch travels
  // as one JSON value of limited size.
  const columns = rows[0].map(
    (_, index) => `json_extract(value,'$[${index}]')`,
  );
  const insert = (batch: string[]) =>
    db.execute(`${statement} SELECT ${columns.join(",")} FROM json_each(?)`, [
      `[${batch.join(",")}]`,
    ]);
  let batch: string[] = [];
  let bytes = 0;
  for (const row of rows) {
    const item = JSON.stringify(row);
    const length = Buffer.byteLength(item) + 1;
    if (batch.length && bytes + length > jsonBatchBytes) {
      await insert(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += length;
  }
  await insert(batch);
}
