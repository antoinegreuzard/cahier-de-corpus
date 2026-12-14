export type SqlValue = string | number | bigint | null | Uint8Array;
export interface Statement<Row> {
  all(...args: SqlValue[]): Row[];
  get(...args: SqlValue[]): Row | undefined;
  run(...args: SqlValue[]): { changes: number | bigint };
}
export interface Database {
  metrics?(): { reads: number; writes: number };
  prepare<Row = Record<string, unknown>>(sql: string): Statement<Row>;
  exec(sql: string): void;
  close(): void;
  transaction<T>(fn: () => T): T;
}
