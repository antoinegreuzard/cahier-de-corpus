"use client";
import type { DocumentCatalog } from "../shared/types.ts";

import { documentSearchPath } from "../shared/search.ts";
import { SearchFilters, useSearchControls } from "./SearchControls.tsx";
import { IndexCoverage } from "./ReadingTools.tsx";

import { Download, Search, X } from "lucide-react";

import { AppLink } from "./AppLink.tsx";
import { useData, useRefresh } from "./data.tsx";
import { categories, DocumentCard, Empty, PageTitle, State } from "./ui.tsx";

export function Documents({ query = "" }: { query?: string }) {
  const { refresh } = useRefresh();
  const { params, search, setSearch, change, reset, offset } =
    useSearchControls(query);
  const category = params.get("category") || "";
  const docs = useData<DocumentCatalog>(documentSearchPath(query), refresh);
  return (
    <>
      <PageTitle
        eyebrow="LE CORPUS"
        title="Les documents"
        description="Sources, travaux et résultats, réunis avec leur provenance. Retrouvez chaque version et chaque pièce originale."
      />
      <div className="document-tools">
        <label className="search">
          <Search size={20} />
          <input
            aria-label="Rechercher dans les documents"
            placeholder="Rechercher un document…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              className="icon-button"
              aria-label="Effacer la recherche"
              onClick={() => setSearch("")}
            >
              <X size={16} />
            </button>
          )}
        </label>
        {!docs.data?.corpus && (
          <AppLink className="button" href="/api/export">
            <Download size={17} />
            Exporter
          </AppLink>
        )}
      </div>
      <SearchFilters
        params={params}
        change={change}
        folders={docs.data?.folders}
        formats={docs.data?.formats}
        reset={reset}
      />
      <IndexCoverage status={docs.data?.index} capped={docs.data?.capped} />
      <div className="category-filter">
        <label className="mobile-category">
          Catégorie
          <select
            value={category}
            onChange={(e) => change("category", e.target.value)}
          >
            <option value="">Tous les documents</option>
            {Object.entries(categories).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="filter-label">Explorer par catégorie</span>
        <div className="filters" aria-label="Catégories">
          {[["", "Tous les documents"], ...Object.entries(categories)].map(
            ([key, label]) => (
              <button
                key={key}
                aria-pressed={category === key}
                className={category === key ? "chosen" : ""}
                onClick={() => change("category", key)}
              >
                {label}
              </button>
            ),
          )}
        </div>
      </div>
      <State state={docs}>
        {({ documents: rows, total }) => (
          <>
            <p className="result-count" aria-live="polite">
              {total.toLocaleString("fr-FR")} document{total > 1 ? "s" : ""}
            </p>
            {rows.length ? (
              <div className="document-grid">
                {rows.map((doc) => (
                  <DocumentCard
                    doc={doc}
                    key={doc.id}
                    highlight={params.get("scope") === "content" ? search : ""}
                  />
                ))}
              </div>
            ) : (
              <Empty
                title={
                  search ||
                  category ||
                  params.get("folder") ||
                  params.get("format")
                    ? "Aucun document ne correspond."
                    : "Le corpus attend ses sources."
                }
                action={
                  !search &&
                  !category &&
                  !params.get("folder") &&
                  !params.get("format")
                }
              >
                {search ||
                category ||
                params.get("folder") ||
                params.get("format")
                  ? "Essayez un autre terme ou réinitialisez les filtres."
                  : "Les documents importés apparaîtront ici après leur publication."}
              </Empty>
            )}
            {total > 24 && (
              <nav className="corpus-pages" aria-label="Pages des documents">
                <button
                  disabled={!offset}
                  onClick={() =>
                    change("offset", String(Math.max(0, offset - 24)))
                  }
                >
                  Précédent
                </button>
                <span>
                  {offset + 1}–{Math.min(offset + 24, total)} /{" "}
                  {total.toLocaleString("fr-FR")}
                </span>
                <button
                  disabled={offset + 24 >= total}
                  onClick={() => change("offset", String(offset + 24))}
                >
                  Suivant
                </button>
              </nav>
            )}
          </>
        )}
      </State>
    </>
  );
}
