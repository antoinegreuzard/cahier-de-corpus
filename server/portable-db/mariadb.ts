import {
  createPool,
  type Pool,
  type PoolConnection,
  type QueryResult,
  type ResultSetHeader,
  type RowDataPacket,
} from "mysql2/promise";
import {
  sqlTransaction,
  type SqlDatabase,
  type SqlExecutor,
  type SqlValue,
} from "./database.ts";

function values(args: readonly SqlValue[]) {
  return args.map((value) =>
    value instanceof Uint8Array ? Buffer.from(value) : value,
  );
}

function executor(
  connection: Pool | PoolConnection,
  textProtocol: boolean,
): SqlExecutor {
  function command<Result extends QueryResult>(
    sql: string,
    args: readonly SqlValue[],
  ) {
    // Hyperdrive only accepts the text protocol for MySQL-family servers.
    // mysql2 binds text values using the connection's active SQL mode.
    return textProtocol
      ? connection.query<Result>(sql, values(args))
      : connection.execute<Result>(sql, values(args));
  }
  return {
    async query<Row>(sql: string, args = []) {
      const [rows] = await command<(Row & RowDataPacket)[]>(sql, args);
      return rows;
    },
    async execute(sql, args = []) {
      const [result] = await command<ResultSetHeader>(sql, args);
      return { changes: result.affectedRows };
    },
  };
}

export function openMariaDbDatabase(
  url: string,
  { textProtocol = false } = {},
): SqlDatabase {
  const uri = new URL(url);
  // Hyperdrive manages TLS to the origin and can advertise this setting in
  // its connection string. mysql2 only accepts its own ssl configuration.
  if (textProtocol) uri.searchParams.delete("ssl-mode");
  const pool = createPool({
    uri: uri.href,
    disableEval: true,
    connectionLimit: 4,
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectTimeout: 10_000,
  });
  return {
    ...executor(pool, textProtocol),
    dialect: "mariadb",
    async transaction(run) {
      const connection = await pool.getConnection();
      let discard = false;
      try {
        return await sqlTransaction(
          executor(connection, textProtocol),
          run,
          () => {
            discard = true;
          },
        );
      } finally {
        if (discard) connection.destroy();
        else connection.release();
      }
    },
    close: () => pool.end(),
  };
}
