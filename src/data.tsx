"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Overview } from "../shared/types.ts";
import type { DataState, Seeds } from "../shared/page-data.ts";
export type { DataState, Seeds } from "../shared/page-data.ts";
const InitialData = createContext<Seeds>({});
const Refresh = createContext({ refresh: 0, changed: () => {} });
const Stale = createContext<{
  stale: boolean;
  report: (id: string, stale: boolean) => void;
}>({ stale: false, report: () => {} });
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
export async function logout() {
  try {
    await api("/api/session", { method: "DELETE" });
  } catch {
    throw new Error(
      "La déconnexion n’a pas pu être confirmée. Votre session est peut-être encore ouverte : réessayez.",
    );
  }
  endSession();
}
/** A failure that says nothing about access to the data, or its existence. */
class TemporaryError extends Error {}
const aborted = (error: unknown) =>
  error instanceof Error && error.name === "AbortError";
export async function api<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const request = {
    ...options,
    cache: "no-store" as const,
    headers: {
      ...(options.body && !(options.body instanceof File)
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
    },
  };
  const response = await fetch(path, request).catch((error: unknown) => {
    if (aborted(error)) throw error;
    throw new TemporaryError(
      "Connexion au service impossible. Vérifiez votre réseau, puis réessayez.",
    );
  });
  if (response.status === 401 && (!options.method || options.method === "GET"))
    endSession();
  const temporary =
    response.ok || response.status >= 500 || response.status === 429;
  const Failure = temporary ? TemporaryError : Error;
  const result = await response.json().catch((error: unknown) => {
    if (aborted(error)) throw error;
    // A proxy or a restarting host can answer with an HTML page.
    throw new Failure(
      "Le service est momentanément indisponible. Réessayez dans un instant.",
    );
  });
  if (!response.ok) throw new Failure(result.error || "La requête a échoué.");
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
  const [staleIds, setStaleIds] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback((id: string, stale: boolean) => {
    setStaleIds((current) => {
      if (current.has(id) === stale) return current;
      const next = new Set(current);
      if (stale) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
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
          <Stale.Provider value={{ stale: staleIds.size > 0, report }}>
            {children}
          </Stale.Provider>
        </Refresh.Provider>
      </InitialData.Provider>
    </PublicDemo.Provider>
  );
}
/**
 * With a revision, a refresh only asks for the data again when it changed or
 * when the last request failed.
 */
export function useData<T>(
  path: string | null,
  refresh = 0,
  revision?: string,
): DataState<T> {
  const id = useId();
  const { report } = useContext(Stale);
  const seeds = useContext(InitialData);
  const initial = (path ? seeds[path] : undefined) as DataState<T> | undefined;
  const [loaded, setLoaded] = useState<{
    path: string;
    refresh: number;
    state: DataState<T>;
  } | null>(null);
  const received = useRef<string | null>(null);
  useEffect(() => {
    if (!path || (refresh === 0 && initial)) return;
    const wanted =
      revision === undefined ? null : JSON.stringify([path, revision]);
    if (wanted && received.current === wanted) return;
    const abort = new AbortController();
    api<T>(path, { signal: abort.signal })
      .then((data) => {
        received.current = wanted;
        setLoaded({
          path,
          refresh,
          state: { data, loading: false, error: "" },
        });
      })
      .catch((e) => {
        if (aborted(e)) return;
        received.current = null;
        setLoaded((previous) => {
          const shown = previous?.path === path ? previous.state : initial;
          // Keep what is on screen through an outage. A refusal or a removed
          // document still replaces it.
          const keep =
            e instanceof TemporaryError &&
            shown &&
            !shown.loading &&
            !shown.error;
          return {
            path,
            refresh,
            state: keep
              ? { ...shown, stale: true }
              : { data: null, loading: false, error: e.message },
          };
        });
      });
    return () => abort.abort();
  }, [path, refresh, revision, initial]);
  const stale = loaded?.path === path && loaded.state.stale === true;
  useEffect(() => {
    if (!stale) return;
    report(id, true);
    return () => report(id, false);
  }, [id, report, stale]);
  if (loaded?.path === path) return loaded.state;
  if (initial) return initial;
  return { data: null, loading: true, error: "" };
}
export function usePageData() {
  const { refresh, changed } = useContext(Refresh);
  const overview = useData<Overview>("/api/overview", refresh);
  return { overview, refresh, changed };
}

export function useStaleData() {
  return useContext(Stale).stale;
}

export function useRefresh() {
  return useContext(Refresh);
}
