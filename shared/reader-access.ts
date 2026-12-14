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
