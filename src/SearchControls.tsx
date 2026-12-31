"use client";
import { useRouter, usePathname } from "next/navigation";
import { useCallback, useEffect, useState, useRef, useId } from "react";
import { SlidersHorizontal, RotateCcw, ChevronDown } from "lucide-react";
import { composed } from "../shared/corpus.ts";
import { NO_EXTENSION } from "../shared/search.ts";
export function useSearchControls(query: string) {
  const router = useRouter(),
    pathname = usePathname();
  const params = new URLSearchParams(query),
    current = params.get("q") || "";
  const [search, setSearch] = useState(current);
  const submitted = useRef(current);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The last address asked for. A slow page still shows the previous one, and
  // the next choice must not lose those it is about to apply.
  const requested = useRef<string | null>(null);
  const pending = useCallback(
    () => new URLSearchParams(requested.current ?? query),
    [query],
  );
  const navigate = useCallback(
    (method: "push" | "replace", next: URLSearchParams, text: string) => {
      submitted.current = text;
      requested.current = next.toString();
      router[method](`${pathname}${next.size ? `?${next}` : ""}`, {
        scroll: false,
      });
    },
    [pathname, router],
  );
  useEffect(() => {
    // Next keeps this page mounted while fetching the destination. Cancel at
    // navigation start, before the pending search can replace that destination.
    const cancel = () => {
      clearTimeout(debounce.current);
      requested.current = null;
    };
    window.addEventListener("cahier:navigate", cancel);
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("cahier:navigate", cancel);
      window.removeEventListener("popstate", cancel);
    };
  }, []);
  useEffect(() => {
    if (requested.current === query) requested.current = null;
    // An earlier page may still arrive before the one asked for last.
    if (requested.current !== null) return;
    // The address decides, also when it replaces a search never displayed.
    if (current !== submitted.current) setSearch(current);
    submitted.current = current;
  }, [query, current]);
  useEffect(() => {
    if (search === current || search === submitted.current) return;
    debounce.current = setTimeout(() => {
      const next = pending();
      next.set("q", search);
      next.delete("offset");
      navigate("replace", next, search);
    }, 250);
    return () => clearTimeout(debounce.current);
  }, [search, current, pending, navigate]);
  const change = (key: string, value: string) => {
    if (key === "offset") {
      // This position belongs to the list on screen: ignore it once another
      // list is on its way.
      const [wanted, shown] = [pending(), new URLSearchParams(query)];
      wanted.delete("offset");
      shown.delete("offset");
      if (
        search !== submitted.current ||
        wanted.toString() !== shown.toString()
      )
        return;
    }
    clearTimeout(debounce.current);
    const next = pending();
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "offset") {
      if (search) next.set("q", search);
      else next.delete("q");
      next.delete("offset");
    }
    navigate("push", next, search);
  };
  const reset = () => {
    clearTimeout(debounce.current);
    const next = pending();
    for (const key of [
      "q",
      "folder",
      "format",
      "sort",
      "scope",
      "category",
      "offset",
    ])
      next.delete(key);
    setSearch("");
    navigate("push", next, "");
  };
  return {
    params,
    search,
    setSearch,
    change,
    reset,
    offset: Math.max(0, Number(params.get("offset")) || 0),
  };
}
export function SearchFilters({
  params,
  change,
  formats = [],
  folders,
  reset,
}: {
  params: URLSearchParams;
  change: (key: string, value: string) => void;
  formats?: string[];
  folders?: string[];
  reset: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const filterId = useId();
  const active = [
    params.get("q"),
    params.get("folder"),
    params.get("format"),
    params.get("category"),
    params.get("sort") && params.get("sort") !== "name",
    params.get("scope") === "content",
  ].filter(Boolean).length;
  return (
    <section
      className="search-refinements"
      aria-label="Filtres de recherche"
      data-expanded={expanded}
    >
      <div className="filter-heading">
        <span className="desktop-filter-heading">
          <SlidersHorizontal size={16} aria-hidden="true" />
          Filtres et tri{" "}
          {active > 0 && <span className="count-badge">{active}</span>}
        </span>
        <button
          className="mobile-filter-toggle"
          aria-expanded={expanded}
          aria-controls={filterId}
          onClick={() => setExpanded((value) => !value)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
          Filtres et tri
          {active > 0 && <span className="count-badge">{active}</span>}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {active > 0 && (
          <button className="filter-reset" onClick={reset}>
            <RotateCcw size={14} aria-hidden="true" />
            Réinitialiser
          </button>
        )}
      </div>
      <div className="search-filters" id={filterId}>
        {folders && (
          <label className="folder-filter">
            Dossier
            <select
              value={composed(params.get("folder") || "")}
              onChange={(e) => change("folder", e.target.value)}
            >
              <option value="">Tous les dossiers</option>
              {folders.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Format
          <select
            value={params.get("format") || ""}
            onChange={(e) => change("format", e.target.value)}
          >
            <option value="">Tous</option>
            {formats.map((f) => (
              <option key={f} value={f}>
                {f === NO_EXTENSION ? "Sans extension" : f.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        <label>
          Trier par
          <select
            value={params.get("sort") || "name"}
            onChange={(e) => change("sort", e.target.value)}
          >
            <option value="name">Nom</option>
            <option value="recent">Date récente</option>
            <option value="size">Taille décroissante</option>
          </select>
        </label>
        <label>
          Rechercher dans
          <select
            value={params.get("scope") || "metadata"}
            onChange={(e) => change("scope", e.target.value)}
          >
            <option value="metadata">Titres et chemins</option>
            <option value="content">Contenu des textes</option>
          </select>
        </label>
      </div>
    </section>
  );
}
