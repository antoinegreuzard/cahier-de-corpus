// Sorting a long run of accents is quadratic: remove them before normalizing.
export const fold = (value: string) =>
  value
    .replace(/\p{M}/gu, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("fr");
export const NO_EXTENSION = "__no_extension__";
export function fileFormat(path: string) {
  const name = path.split(/[\\/]/).at(-1) || "";
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1
    ? name.slice(dot + 1).toLowerCase()
    : NO_EXTENSION;
}
export const folderOf = (path: string) =>
  path.slice(0, path.lastIndexOf("/") + 1);
export type SearchOptions = {
  folder: string;
  format: string;
  sort: string;
  scope: string;
};
export function searchOptions(query: URLSearchParams): SearchOptions {
  return {
    folder: (query.get("folder") || "").slice(0, 2000),
    format: (query.get("format") || "").slice(0, 20),
    sort: ["name", "recent", "size"].includes(query.get("sort") || "")
      ? query.get("sort")!
      : "name",
    scope: query.get("scope") === "content" ? "content" : "metadata",
  };
}
export function searchParams(query: string) {
  const params = new URLSearchParams(query);
  return new URLSearchParams({
    q: (params.get("q") || "").slice(0, 300),
    category: params.get("category") || "",
    offset: String(
      Math.max(
        0,
        Math.min(20000, Math.floor(Number(params.get("offset")) || 0)),
      ),
    ),
    ...searchOptions(params),
  });
}
export const documentSearchPath = (query: string) =>
  `/api/document-catalog?${searchParams(query)}`;
export type IndexStatus = {
  enabled: boolean;
  mode?: "background" | "ingest";
  snapshot: string | null;
  cursor: number;
  total: number;
  indexed: number;
  partial: number;
  bytes: number;
  paused: string;
  day: string;
  reads: number;
  writes: number;
  complete: boolean;
  /** Whether these counters describe the currently requested publication. */
  snapshotCurrent?: boolean;
  cleanupPending?: boolean;
  limits: {
    fileBytes: number;
    textBytes?: number;
    dailyReads?: number;
    dailyWrites?: number;
  };
};
export type ContentHit = { path: string; snippet: string; partial: boolean };
export type ContentResults = {
  hits: ContentHit[];
  capped: boolean;
  status: IndexStatus;
};
export type RelatedLink = {
  member?: string;
  path: string;
  fragment: string;
  href: string;
  state: "available" | "missing" | "removed" | "unavailable" | "pruned";
};
export type Relations = {
  snapshot: string;
  outgoing: RelatedLink[];
  incoming: { path: string; href: string }[];
  analyzed: boolean;
  partial: boolean;
  incomingPartial: boolean;
  coverage?: {
    outgoing: (
      | "text-limit"
      | "link-limit"
      | "text-encoding"
      | "legacy-partial"
      | "not-analyzed"
      | "unsupported-format"
    )[];
    incoming: (
      | "processing"
      | "corpus-partial"
      | "mentions-limit"
      | "scan-limit"
      | "different-snapshot"
    )[];
    index: IndexStatus;
  };
};
