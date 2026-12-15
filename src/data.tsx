"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Overview } from "../shared/types.ts";
import type { DataState, Seeds } from "../shared/page-data.ts";
export type { DataState, Seeds } from "../shared/page-data.ts";
const InitialData = createContext<Seeds>({});
const Refresh = createContext({ refresh: 0, changed: () => {} });
const PublicDemo = createContext(false);

export function usePublicDemo() {
  return useContext(PublicDemo);
}

export function endSession() {
  window.dispatchEvent(new Event("cahier-session-ended"));
  try {
    localStorage.setItem("cahier-logout", String(Date.now()));
  } catch {
    /* Navigation still clears this tab when storage is unavailable. */
  }
  window.location.replace("/");
}
export async function api<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...options,
    cache: "no-store",
    headers: {
      ...(options.body && !(options.body instanceof File)
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
    },
  });
  const result = await response.json();
  if (!response.ok) {
    if (
      response.status === 401 &&
      (!options.method || options.method === "GET")
    )
      endSession();
    throw new Error(result.error || "La requête a échoué.");
  }
  return result;
}
export function DataProvider({
  seeds,
  demo = false,
  children,
}: {
  seeds: Seeds;
  demo?: boolean;
  children: ReactNode;
}) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setRefresh((n) => n + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  return (
    <PublicDemo.Provider value={demo}>
      <InitialData.Provider value={seeds}>
        <Refresh.Provider
          value={{ refresh, changed: () => setRefresh((n) => n + 1) }}
        >
          {children}
        </Refresh.Provider>
      </InitialData.Provider>
    </PublicDemo.Provider>
  );
}
export function useData<T>(path: string | null, refresh = 0): DataState<T> {
  const seeds = useContext(InitialData);
  const initial = (path ? seeds[path] : undefined) as DataState<T> | undefined;
  const [loaded, setLoaded] = useState<{
    path: string;
    refresh: number;
    state: DataState<T>;
  } | null>(null);
  useEffect(() => {
    if (!path || (refresh === 0 && initial)) return;
    const abort = new AbortController();
    api<T>(path, { signal: abort.signal })
      .then((data) =>
        setLoaded({
          path,
          refresh,
          state: { data, loading: false, error: "" },
        }),
      )
      .catch((e) => {
        if (e.name !== "AbortError")
          setLoaded({
            path,
            refresh,
            state: { data: null, loading: false, error: e.message },
          });
      });
    return () => abort.abort();
  }, [path, refresh, initial]);
  if (loaded?.path === path) return loaded.state;
  if (initial) return initial;
  return { data: null, loading: true, error: "" };
}
export function usePageData() {
  const { refresh, changed } = useContext(Refresh);
  const overview = useData<Overview>("/api/overview", refresh);
  return { overview, refresh, changed };
}

export function useRefresh() {
  return useContext(Refresh);
}
