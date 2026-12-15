import pg, { type Pool, type PoolClient } from "pg";
import {
  sqlTransaction,
  type SqlDatabase,
  type SqlExecutor,
} from "./database.ts";

export function postgresSql(sql: string, parameterCount: number) {
  let index = 0;
  const statement = sql.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*|\/\*[\s\S]*?\*\/|\$(\w*)\$[\s\S]*?\$\1\$|\?/g,
    (token) => (token === "?" ? `$${++index}` : token),
  );
  if (index !== parameterCount)
    throw new Error("Le nombre de paramètres SQL est incorrect.");
  return statement;
}

function executor(connection: Pool | PoolClient): SqlExecutor {
  return {
    async query<Row>(sql: string, args = []) {
      const { rows } = await connection.query(postgresSql(sql, args.length), [
        ...args,
      ]);
      return rows as Row[];
    },
    async execute(sql, args = []) {
      const result = await connection.query(postgresSql(sql, args.length), [
        ...args,
      ]);
      return { changes: result.rowCount ?? 0 };
    },
  };
}

export function openPostgresDatabase(connectionString: string): SqlDatabase {
  const pool = new pg.Pool({
    connectionString,
    max: 4,
    connectionTimeoutMillis: 10_000,
  });
  // The pool removes a failed idle connection itself. Handle its background
  // error event so a peer can interrupt idle connections without exiting Node.
  pool.on("error", () => {});
  return {
    ...executor(pool),
    dialect: "postgres",
    async transaction(run) {
      const connection = await pool.connect();
      let discard = false;
      try {
        return await sqlTransaction(executor(connection), run, () => {
          discard = true;
        });
      } finally {
        connection.release(discard);
      }
    },
    close: () => pool.end(),
  };
}
