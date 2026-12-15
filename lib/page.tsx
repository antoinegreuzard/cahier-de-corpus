import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import type { PageData, PageView } from "../shared/page-data.ts";
import { SessionBoundary } from "../src/SessionBoundary.tsx";
import { backend } from "./backend.ts";
export type Search = Promise<Record<string, string | string[] | undefined>>;
export async function searchQuery(searchParams: Search) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value)
      ? value
      : value === undefined
        ? []
        : [value])
      query.append(key, item);
  }
  return query;
}
export async function privatePage(
  query: URLSearchParams,
  children: ReactNode,
  view: PageView,
  id = "",
) {
  const result = await backend<PageData>(
    `/api/page-data?${new URLSearchParams({ view, query: query.toString(), id })}`,
  );
  if (view === "administration" && result.data?.access.demo) notFound();
  const access = {
    loading: false,
    data: result.data?.access || null,
    error: result.error,
  };
  const seeds = result.data?.seeds || {};
  return (
    <SessionBoundary
      key={`${view}:${access.data?.role}:${access.data?.allowed}`}
      access={access}
      seeds={seeds}
      authError={query.has("auth_error")}
    >
      {access.data?.allowed ? children : null}
    </SessionBoundary>
  );
}
