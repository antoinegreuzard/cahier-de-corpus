export type ReaderGrant = {
  id: string;
  kind: "google" | "key";
  label: string;
  email: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};
export type ReaderAccessStatus = {
  grants: ReaderGrant[];
  googleAvailable: boolean;
};
export const READER_KEY_PREFIX = "cahier_read_";

export function isReaderKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9]{0,62}_read_[A-Za-z0-9_-]{43}$/.test(value)
  );
}
