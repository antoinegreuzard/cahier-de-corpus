"use client";
import { useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Pin, Plus, X } from "lucide-react";
import type { HomeDocument, HomeDocuments } from "../shared/home-documents.ts";
import type { DocumentCatalog } from "../shared/types.ts";
import { errorMessage } from "../shared/errors.ts";
import { api, useData, useRefresh } from "./data.tsx";
import { State } from "./ui.tsx";

export function HomeDocumentsAdmin() {
  const { refresh, changed } = useRefresh();
  const state = useData<HomeDocuments>("/api/admin/home-documents", refresh);
  const [draft, setDraft] = useState<HomeDocument[] | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<DocumentCatalog | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selection = draft ?? state.data?.selection ?? [];
  async function search(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      setResults(
        await api<DocumentCatalog>(
          `/api/document-catalog?${new URLSearchParams({ q: query, limit: "10" })}`,
        ),
      );
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const updated = await api<HomeDocuments>("/api/admin/home-documents", {
        method: "POST",
        body: JSON.stringify({ ids: selection.map((d) => d.id) }),
      });
      setDraft(updated.selection);
      setMessage(
        updated.selection.length
          ? "La sélection est enregistrée sur l’accueil."
          : "L’accueil utilise à nouveau la sélection automatique.",
      );
      changed();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  function move(index: number, step: number) {
    const next = [...selection];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    setDraft(next);
    setMessage("");
  }
  return (
    <section
      className="panel home-documents-admin"
      aria-label="Documents de l’accueil"
      aria-busy={busy}
    >
      <details>
        <summary>
          <h2>
            <Pin size={20} aria-hidden="true" /> Documents de l’accueil
          </h2>
        </summary>
        <p>
          Choisissez jusqu’à trois documents de référence et leur ordre. Leur
          dernière version publiée sera toujours utilisée.
        </p>
        <State state={state}>
          {() => (
            <>
              <p>
                {selection.length
                  ? `${selection.length} / 3 documents sélectionnés`
                  : "Sélection automatique : fichiers à la racine, puis ordre alphabétique."}
              </p>
              <ol className="home-selection">
                {selection.map((doc, index) => (
                  <li key={doc.id}>
                    <div>
                      <strong>{doc.title}</strong>
                      <small>{doc.path}</small>
                      {!doc.available && (
                        <span className="coverage-warning">
                          Absent de la publication actuelle : retirez-le ou
                          remplacez-le.
                        </span>
                      )}
                    </div>
                    <div className="home-selection-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={busy || index === 0}
                        aria-label={`Monter ${doc.title}`}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={busy || index === selection.length - 1}
                        aria-label={`Descendre ${doc.title}`}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        aria-label={`Retirer ${doc.title}`}
                        onClick={() => {
                          setDraft(selection.filter((d) => d.id !== doc.id));
                          setMessage("");
                        }}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
              <form onSubmit={search} className="home-document-search">
                <label htmlFor="home-document-query">
                  Rechercher un document publié
                </label>
                <div>
                  <input
                    id="home-document-query"
                    value={query}
                    maxLength={300}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Titre ou chemin du document"
                  />
                  <button className="button" disabled={busy}>
                    Rechercher
                  </button>
                </div>
              </form>
              {results && (
                <>
                  <p role="status">
                    {results.total.toLocaleString("fr-FR")} résultat(s)
                    {results.total > results.documents.length &&
                      " · les dix premiers sont affichés, précisez la recherche"}
                    .
                  </p>
                  <ul className="home-selection home-search-results">
                    {results.documents.map((doc) => (
                      <li key={doc.id}>
                        <div>
                          <strong>{doc.title}</strong>
                          <small>{doc.path}</small>
                        </div>
                        <button
                          className="button"
                          disabled={
                            busy ||
                            selection.length >= 3 ||
                            selection.some((d) => d.id === doc.id)
                          }
                          aria-label={`Ajouter ${doc.title} à l’accueil`}
                          onClick={() => {
                            setDraft([
                              ...selection,
                              {
                                id: doc.id,
                                title: doc.title,
                                path: doc.path,
                                available: true,
                              },
                            ]);
                            setMessage("");
                          }}
                        >
                          <Plus size={16} aria-hidden="true" /> Ajouter
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="maintenance-actions">
                <button
                  className="button primary"
                  disabled={busy || draft === null}
                  onClick={save}
                >
                  {busy ? "En cours…" : "Enregistrer la sélection"}
                </button>
                <button
                  className="button"
                  disabled={busy || !selection.length}
                  onClick={() => {
                    setDraft([]);
                    setMessage("");
                  }}
                >
                  Revenir au choix automatique
                </button>
              </div>
            </>
          )}
        </State>
        {message && <p role="status">{message}</p>}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
      </details>
    </section>
  );
}
