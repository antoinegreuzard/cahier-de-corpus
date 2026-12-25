import type { Access } from "./types.ts";
import { corpusSeed } from "./page-paths.ts";
import { documentSearchPath } from "./search.ts";

export type DataState<T> = {
  loading: boolean;
  data: T | null;
  error: string;
  /** The last refresh failed; data is the previous successful response. */
  stale?: boolean;
};
export type Seeds = Record<string, DataState<unknown>>;
export type PageData = { access: Access; seeds: Seeds };
export const pageViews = [
  "home",
  "documents",
  "reader",
  "corpus",
  "historique",
  "journal",
  "administration",
] as const;
export type PageView = (typeof pageViews)[number];
// Only this allowlist selects reads. Clients cannot submit arbitrary API paths.
export function pagePaths(
  view: PageView,
  query: URLSearchParams,
  id = "",
  admin = false,
): string[] {
  switch (view) {
    case "home":
      return ["/api/overview", "/api/home-documents"];
    case "documents":
      return [documentSearchPath(query.toString())];
    case "reader":
      return [
        `/api/documents/${encodeURIComponent(id)}?${new URLSearchParams({ ...Object.fromEntries(query), metadata: "1" })}`,
      ];
    case "corpus":
      return [corpusSeed(query)];
    case "historique":
      return [
        "/api/overview",
        `/api/publication-catalog?offset=0&publication=${encodeURIComponent(query.get("publication") || "")}`,
      ];
    case "journal":
      return [
        "/api/overview",
        "/api/publication-catalog?offset=0&publication=",
      ];
    case "administration":
      return [
        "/api/overview",
        "/api/admin/session",
        ...(admin
          ? [
              "/api/admin/status",
              "/api/admin/readers",
              "/api/admin/home-documents",
            ]
          : []),
      ];
  }
}
