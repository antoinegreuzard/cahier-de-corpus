import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { openPortableDatabase } from "../../server/portable-db/index.ts";
import { openMariaDbDatabase } from "../../server/portable-db/mariadb.ts";
import { postgresSql } from "../../server/portable-db/postgres.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import {
  initializePortableSchema,
  setSetting,
  setting,
} from "../../server/portable/schema.ts";

test("PostgreSQL placeholders preserve text, identifiers and comments", () => {
  assert.equal(
    postgresSql(`SELECT '?', "?", $$?$$, $tag$?$tag$, /* ? */ ? -- ?\n, ?`, 2),
    `SELECT '?', "?", $$?$$, $tag$?$tag$, /* ? */ $1 -- ?\n, $2`,
  );
  assert.throws(() => postgresSql("SELECT ?, ?", 1), /nombre de paramètres/);
});

test("the remote SQL adapters can be opened and closed before the first connection", async () => {
  const profiles = [
    {
      driver: "postgres",
      url: "postgres://reader:password@database.invalid/corpus",
      dialect: "postgres",
    },
    {
      driver: "postgres",
      url: "postgresql://reader:password@database.invalid/corpus",
      dialect: "postgres",
    },
    {
      driver: "mariadb",
      url: "mysql://reader:password@database.invalid/corpus",
      dialect: "mariadb",
    },
    {
      driver: "mariadb",
      url: "mariadb://reader:password@database.invalid/corpus",
      dialect: "mariadb",
    },
    {
      driver: "libsql",
      url: "libsql://database.invalid",
      authToken: "fixture-token",
      dialect: "sqlite",
    },
    {
      driver: "libsql",
      url: "https://database.invalid",
      authToken: "fixture-token",
      dialect: "sqlite",
    },
    {
      driver: "libsql",
      url: "http://127.0.0.1:58080",
      authToken: "fixture-token",
      dialect: "sqlite",
    },
  ];
  const bytes = new Uint8Array([0, 1, 200, 0]).subarray(1, 3);
  for (const profile of profiles) {
    const database = openPortableDatabase(profile);
    assert.equal(database.dialect, profile.dialect);
    await database.close();
    await assert.rejects(
      database.query("SELECT ?", [bytes]),
      /closed|end on the pool/i,
    );
    await assert.rejects(
      database.execute("SELECT ?", [bytes]),
      /closed|end on the pool/i,
    );
    await assert.rejects(
      database.transaction(async () => {
        assert.fail("A closed adapter must not start a transaction");
      }),
      /closed|end on the pool/i,
    );
  }
});

test("invalid SQL driver addresses and options fail before connecting and redact credentials", () => {
  const password = "fixture-private-password";
  const fixtures = [
    [
      {
        driver: "sqlite",
        url: `postgres://user:${password}@database.invalid/corpus`,
      },
      /moteur.*inconnu/,
    ],
    [{ driver: "postgres", url: "" }, /adresse.*requise/],
    [{ driver: "postgres", url: password }, /adresse.*invalide/],
    [
      {
        driver: "postgres",
        url: `mysql://user:${password}@database.invalid/corpus`,
      },
      /adresse.*invalide/,
    ],
    [
      {
        driver: "mariadb",
        url: `mysql://user:${password}@database.invalid/corpus#secret`,
      },
      /adresse.*invalide/,
    ],
    [
      {
        driver: "mariadb",
        url: `mysql://user:${password}@database.invalid/corpus?ssl=${password}`,
      },
      /options.*invalides/,
    ],
    [
      { driver: "libsql", url: "https://database.invalid", authToken: "  " },
      /jeton.*requis/,
    ],
    [
      {
        driver: "libsql",
        url: `http://database.invalid?authToken=${password}`,
        authToken: password,
      },
      /adresse chiffrée/,
    ],
    [
      {
        driver: "libsql",
        url: `libsql://database.invalid:443?tls=0&authToken=${password}`,
        authToken: password,
      },
      /adresse chiffrée/,
    ],
    [
      {
        driver: "libsql",
        url: `https://database.invalid?tls=${password}`,
        authToken: password,
      },
      /options.*invalides/,
    ],
  ];
  for (const [options, expected] of fixtures)
    assert.throws(
      () => openPortableDatabase(options),
      (error) => {
        assert.match(error.message, expected);
        assert.equal(error.message.includes(password), false);
        assert.equal(error.cause, undefined);
        return true;
      },
    );
});

test(
  "MariaDB text-mode parameters follow the connection's backslash mode",
  {
    skip: !process.env.CAHIER_TEST_MARIADB_URL,
  },
  async (t) => {
    const database = openMariaDbDatabase(process.env.CAHIER_TEST_MARIADB_URL, {
      textProtocol: true,
    });
    t.after(() => database.close());
    const payload = "Passage 'entre guillemets', barre \\ puis 🌿 et ?";
    await database.transaction(async (connection) => {
      for (const mode of ["", "NO_BACKSLASH_ESCAPES"]) {
        await connection.execute("SET SESSION sql_mode=?", [mode]);
        assert.equal(
          (
            await connection.query("SELECT @@SESSION.sql_mode AS current_mode")
          )[0].current_mode,
          mode,
        );
        assert.equal(
          (await connection.query("SELECT ? AS original", [payload]))[0]
            .original,
          payload,
        );
      }
    });
  },
);

const engines = [
  { dialect: "sqlite", open: () => openLocalSqlite(), blobType: "BLOB" },
  {
    dialect: "postgres",
    url: process.env.CAHIER_TEST_POSTGRES_URL,
    blobType: "BYTEA",
  },
  {
    dialect: "mariadb",
    url: process.env.CAHIER_TEST_MARIADB_URL,
    blobType: "MEDIUMBLOB",
  },
  {
    dialect: "sqlite",
    driver: "libsql",
    url: process.env.CAHIER_TEST_LIBSQL_URL,
    authToken: process.env.CAHIER_TEST_LIBSQL_AUTH_TOKEN || "local-test-token",
    blobType: "BLOB",
  },
];

test(
  "MariaDB stores Unicode corpus data and migrates older Latin-1 columns",
  { skip: !process.env.CAHIER_TEST_MARIADB_URL },
  async (t) => {
    const connection = openMariaDbDatabase(process.env.CAHIER_TEST_MARIADB_URL);
    const suffix = randomBytes(8).toString("hex");
    const tables = new Set();
    const scope = (sql) =>
      sql.replace(/\bcahier_\w+\b/g, (name) => {
        const table = `${name}_${suffix}`;
        if (sql.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `))
          tables.add(table);
        return table;
      });
    const db = {
      dialect: "mariadb",
      query: (sql, args) => connection.query(scope(sql), args),
      execute: (sql, args) => connection.execute(scope(sql), args),
    };
    t.after(async () => {
      try {
        for (const table of tables)
          await connection.execute(`DROP TABLE IF EXISTS ${table}`);
      } finally {
        await connection.close();
      }
    });

    await initializePortableSchema(db);
    assert.equal(await setting(db, "mariaDbUtf8Text"), "1");
    const emoji = "Carnet 東京 📚";
    await setSetting(db, "home", emoji);
    assert.equal(await setting(db, "home"), emoji);

    await setSetting(db, "home", "Café");
    await setSetting(db, "mariaDbUtf8Text", "");
    await db.execute(
      "ALTER TABLE cahier_config MODIFY COLUMN value LONGTEXT CHARACTER SET latin1 NOT NULL",
    );
    await db.execute(
      "ALTER TABLE cahier_entries MODIFY COLUMN path LONGTEXT CHARACTER SET latin1 NOT NULL",
    );
    await db.execute(
      `INSERT INTO cahier_entries(run_id,file_id,path_hash,path,metadata,fingerprint,version_no)
       VALUES ('fixture','file','hash',?,'{}','revision',1)`,
      ["Café.md"],
    );
    await initializePortableSchema(db);
    assert.equal(await setting(db, "home"), "Café");
    assert.deepEqual(await db.query("SELECT path FROM cahier_entries"), [
      { path: "Café.md" },
    ]);
    const paths = await db.query("SHOW FULL COLUMNS FROM cahier_entries");
    assert.match(
      paths.find(({ Field }) => Field === "path").Collation,
      /^utf8mb4_/,
    );
    await setSetting(db, "home", emoji);
    await db.execute("UPDATE cahier_entries SET path=?", [`${emoji}.md`]);
    assert.equal(await setting(db, "home"), emoji);
    await initializePortableSchema(db);
    assert.deepEqual(await db.query("SELECT path FROM cahier_entries"), [
      { path: `${emoji}.md` },
    ]);
    assert.equal(await setting(db, "home"), emoji);
  },
);

for (const {
  dialect,
  driver = dialect,
  url,
  authToken,
  open,
  blobType,
} of engines)
  test(
    `${driver} preserves bytes and transaction commit and rollback`,
    {
      skip:
        !open && !url
          ? "Address of the isolated SQL test database is not configured"
          : false,
    },
    async () => {
      const database = open
        ? open()
        : openPortableDatabase({ driver, url, authToken });
      assert.equal(database.dialect, dialect);
      const table = `cahier_test_${randomBytes(8).toString("hex")}`;
      const payload = new Uint8Array([9, 0, 1, 200, 255, 9]).subarray(1, 5);
      const title = "L’extrait dit 'oui' ? \\ puis 🌿";
      try {
        await database.execute(
          `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, title TEXT NOT NULL, payload ${blobType})`,
        );
        await assert.rejects(
          database.transaction(async (connection) => {
            assert.deepEqual(
              await connection.execute(
                `INSERT INTO ${table} (id, title) VALUES (?, ?)`,
                [1, title],
              ),
              { changes: 1 },
            );
            assert.equal(
              (
                await connection.query(
                  `SELECT title FROM ${table} WHERE id = ?`,
                  [1],
                )
              )[0].title,
              title,
            );
            throw new Error("rollback fixture");
          }),
          /rollback fixture/,
        );
        assert.deepEqual(await database.query(`SELECT id FROM ${table}`), []);
        await Promise.all(
          [2, 3].map((id) =>
            database.transaction(async (connection) => {
              await connection.execute(
                `INSERT INTO ${table} (id, title, payload) VALUES (?, ?, ?)`,
                [id, title, payload],
              );
              assert.equal(
                (
                  await connection.query(
                    `SELECT title FROM ${table} WHERE id = ?`,
                    [id],
                  )
                )[0].title,
                title,
              );
            }),
          ),
        );
        const rows = await database.query(
          `SELECT id, title, payload FROM ${table} ORDER BY id`,
        );
        assert.deepEqual(
          rows.map((row) => [
            Number(row.id),
            row.title,
            [...new Uint8Array(row.payload)],
          ]),
          [
            [2, title, [...payload]],
            [3, title, [...payload]],
          ],
        );
        assert.deepEqual(
          await database.execute(`UPDATE ${table} SET title = ? WHERE id = ?`, [
            "absent",
            99,
          ]),
          { changes: 0 },
        );
      } finally {
        try {
          await database.execute(`DROP TABLE IF EXISTS ${table}`);
        } finally {
          await database.close();
        }
      }
    },
  );
