import { searchParams } from "./search.ts";
export function corpusFileUrl(
  path: string,
  snapshot: string,
  mode = "info",
  member = "",
) {
  return `/api/corpus/file?${new URLSearchParams({ path, snapshot, mode, ...(member ? { member } : {}) })}`;
}
export function corpusSeed(query: URLSearchParams) {
  const path = query.get("path") || "",
    snapshot = query.get("snapshot") || "";
  return path && !path.endsWith("/")
    ? corpusFileUrl(path, snapshot, "info", query.get("member") || "")
    : corpusSearchPath(query.toString());
}

export function corpusSearchPath(query: string) {
  const params = new URLSearchParams(query),
    filters = searchParams(query);
  filters.delete("category");
  filters.delete("folder");
  return `/api/corpus?${new URLSearchParams({ prefix: params.get("path") || "", snapshot: params.get("snapshot") || "", ...Object.fromEntries(filters) })}`;
}
