import type { CorpusStorageStatus } from "./corpus.ts";

export type Category =
  | "travaux"
  | "resultats"
  | "hypotheses"
  | "sources"
  | "veille"
  | "plan"
  | "correspondance";
export type Status = "a_verifier" | "documente" | "indecidable" | "hypothese";
export type Role = "admin" | "reader";
export type ImportResult = {
  added: number;
  updated: number;
  unchanged: number;
};
export type UploadLimits = {
  fileBytes: number;
  archiveBytes: number;
  totalBytes: number;
};
export type Version = {
  version: number;
  imported_at: string;
  publication_id: string | null;
  source_date: string | null;
};
export type Revision = Version & {
  id: number;
  document_id: string;
  title: string;
  category: Category;
  status: Status;
  source_url: string | null;
  origin: string;
  filename: string;
  body: string;
  hash: string;
  source_revision: string | null;
};
export type DocumentSummary = Omit<
  Revision,
  "id" | "document_id" | "body" | "source_revision"
> & {
  id: string;
  revision_id: number;
  source_key: string;
  bytes: number;
  excerpt: string;
};
export type DocumentDetail = Revision & {
  bytes: number;
  versions: Version[];
  linkRoots?: readonly string[];
};
export type CatalogDocument = Pick<
  DocumentSummary,
  | "id"
  | "title"
  | "category"
  | "excerpt"
  | "filename"
  | "version"
  | "source_date"
  | "imported_at"
  | "bytes"
> & { href: string; path: string; modifiedAt?: string | null };
export type DocumentCatalog = {
  folders?: string[];
  formats?: string[];
  index?: import("./search.ts").IndexStatus;
  capped?: boolean;
  documents: CatalogDocument[];
  total: number;
  corpus: boolean;
};
export type PublicationChange = {
  id: string;
  title: string;
  category: Category;
  status: Status;
  from_version: number;
  to_version: number;
  revisions: number;
};
export type Publication = {
  id: string;
  date: string;
  created_at: string;
  mode: string;
  changes: PublicationChange[];
};
export type PublicationResult = { id: string; count: number; date: string };
export type PublicationSummary = {
  id: string;
  date: string;
  created_at: string;
  source: "corpus" | "carnet";
  mode: string;
  files: number;
  added: number;
  updated: number;
  removed: number;
  preview: string[];
  href: string | null;
};
export type PublicationItem = {
  id: string;
  title: string;
  path: string;
  kind: "added" | "updated" | "removed";
  version: number;
  previousVersion: number | null;
  href: string | null;
};
export type PublicationFeed = { items: PublicationSummary[]; total: number };
export type PublicationItems = { items: PublicationItem[]; total: number };
export type SyncAttempt = {
  at: string;
  operation: "begin" | "commit" | "publish";
  outcome: "running" | "success" | "failed";
  code?: string;
};
export type LibrarySync = {
  method: "work" | "folder" | "source" | "collector" | "manual";
  lastCompletedAt: string | null;
  active: { runId: string; total: number; received: number } | null;
  lastAttempt: SyncAttempt | null;
};
export type Access = {
  private: boolean;
  allowed: boolean;
  role: Role | null;
  demo?: true;
  providers?: ("github" | "google")[];
  uploadLimits: UploadLimits;
};
export type Overview = {
  documents: number;
  corpusFiles?: number;
  revisions: number;
  publications: number;
  latest: PublicationSummary | null;
  nextPublication: string;
  timezone: string;
  hour: string;
  uploadLimits: UploadLimits;
  lastCheck: string | null;
  libraryConnected: boolean;
  libraryLastSync: string | null;
  librarySyncFailed: boolean;
  librarySync: LibrarySync;
  coverage: string;
};
export type AdminStatus = {
  pending: number;
  corpusAvailable: boolean;
  corpusSyncAvailable?: boolean;
  corpusPending: { runId: string; files: number; releaseAt: string } | null;
  corpusStorage?: CorpusStorageStatus | null;
  documents: DocumentSummary[];
  librarySyncError: string | null;
};
export type Session = { expiry: number; role: Role; grantId?: string };
export interface SessionStore {
  get(id: string): Session | undefined;
  set(id: string, value: Session): unknown;
  delete(id: string): unknown;
  prune(): void;
}
