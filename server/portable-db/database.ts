export type SqlValue = string | number | bigint | boolean | null | Uint8Array;
export type SqlDialect = "postgres" | "mariadb" | "sqlite";

export interface SqlExecutor {
  query<Row>(sql: string, args?: readonly SqlValue[]): Promise<Row[]>;
  execute(
    sql: string,
    args?: readonly SqlValue[],
  ): Promise<{ changes: number }>;
}

export interface SqlDatabase extends SqlExecutor {
  readonly dialect: SqlDialect;
  transaction<T>(run: (transaction: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function sqlTransaction<T>(
  connection: SqlExecutor,
  run: (transaction: SqlExecutor) => Promise<T>,
  discard: () => void,
) {
  await connection.execute("BEGIN");
  try {
    const result = await run(connection);
    await connection.execute("COMMIT");
    return result;
  } catch (error) {
    try {
      await connection.execute("ROLLBACK");
    } catch {
      discard();
    }
    throw error;
  }
}
