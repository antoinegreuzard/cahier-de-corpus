import {
  createClient,
  type Client,
  type Transaction,
} from "@libsql/client/web";
import type { SqlDatabase, SqlExecutor, SqlValue } from "./database.ts";

function values(args: readonly SqlValue[]) {
  return args.map((value) =>
    value instanceof Uint8Array ? Uint8Array.from(value).buffer : value,
  );
}

function executor(connection: Client | Transaction): SqlExecutor {
  return {
    async query<Row>(sql: string, args = []) {
      const { rows } = await connection.execute({ sql, args: values(args) });
      return rows as Row[];
    },
    async execute(sql, args = []) {
      const result = await connection.execute({ sql, args: values(args) });
      return { changes: result.rowsAffected };
    },
  };
}

export function openLibsqlDatabase(
  url: string,
  authToken: string,
): SqlDatabase {
  const client = createClient({ url, authToken });
  return {
    ...executor(client),
    dialect: "sqlite",
    async transaction(run) {
      const transaction = await client.transaction("write");
      try {
        const result = await run(executor(transaction));
        await transaction.commit();
        return result;
      } catch (error) {
        if (!transaction.closed) await transaction.rollback().catch(() => {});
        throw error;
      } finally {
        transaction.close();
      }
    },
    async close() {
      client.close();
    },
  };
}
