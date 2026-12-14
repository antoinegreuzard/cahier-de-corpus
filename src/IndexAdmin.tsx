"use client";
import { useState } from "react";
import { Search, Pause, Play, RotateCw, ChevronDown } from "lucide-react";
import { useData, api, useRefresh } from "./data.tsx";
import { indexPresentation } from "./index-presentation.ts";
import type { IndexStatus } from "../shared/search.ts";
import { CoverageDetails } from "./CoverageDetails.tsx";
const number = (value: number) => value.toLocaleString("fr-FR");
export function IndexAdmin() {
  const [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const tick = useRefresh();
  const { data, error } = useData<IndexStatus | null>(
    "/api/search-index",
    refresh + tick.refresh,
  );
  async function change(action: "pause" | "enable") {
    setBusy(true);
    setMessage("");
    try {
      await api("/api/admin/search-index", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      setRefresh((n) => n + 1);
    } catch {
      setMessage(
        "La commande n’a pas abouti. Réessayez après vérification de l’état.",
      );
    } finally {
      setBusy(false);
    }
  }
  const presentation = data ? indexPresentation(data) : null;
  const automatic =
    data?.enabled && (!data.paused || data.paused === "daily-budget");
  const percent = data?.complete
    ? 100
    : data?.total
      ? Math.min(100, (data.cursor / data.total) * 100)
      : 0;
  return (
    <section
      className="panel index-admin"
      aria-labelledby="index-title"
      aria-busy={busy}
    >
      <div className="maintenance-heading">
        <div className="panel-label">
          <Search size={20} aria-hidden="true" />
          <h2 id="index-title">Recherche dans les textes</h2>
        </div>
        {presentation && (
          <span className={`status-badge ${presentation.tone}`}>
            {presentation.label}
          </span>
        )}
      </div>
      {data && presentation ? (
        <>
          <div className="index-progress-label">
            <span>
              <strong>{number(data.cursor)}</strong> / {number(data.total)}{" "}
              fichiers examinés
            </span>
            <span>
              {percent.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %
            </span>
          </div>
          <progress
            className="index-progress"
            value={data.complete ? Math.max(1, data.total) : data.cursor}
            max={Math.max(1, data.total)}
            aria-label="Progression de l’indexation"
          />
          <p className="index-state" role="status">
            {presentation.description}
          </p>
          {data.partial > 0 && (
            <p className="coverage-warning">
              <strong>Couverture partielle</strong> · {number(data.partial)}{" "}
              contenus distincts analysés en partie.
            </p>
          )}
          <CoverageDetails status={data} />
          <div className="maintenance-actions">
            <button
              className="button"
              disabled={busy}
              onClick={() => change(automatic ? "pause" : "enable")}
            >
              {automatic ? (
                <Pause size={15} aria-hidden="true" />
              ) : data.paused ? (
                <RotateCw size={15} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
              {busy
                ? "Mise à jour…"
                : automatic
                  ? data.paused
                    ? "Suspendre la reprise"
                    : "Mettre en pause"
                  : data.indexed
                    ? "Reprendre l’indexation"
                    : "Activer l’indexation"}
            </button>
          </div>
          {message && (
            <p className="notice error" role="alert">
              {message}
            </p>
          )}
          <details className="index-budget">
            <summary>
              Budgets de l’index <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <dl>
              <div>
                <dt>Texte indexé</dt>
                <dd>
                  {(data.bytes / 1024 / 1024).toLocaleString("fr-FR", {
                    maximumFractionDigits: 1,
                  })}{" "}
                  / {number(data.limits.textBytes / 1024 / 1024)} Mio
                </dd>
              </div>
              <div>
                <dt>Lectures aujourd’hui</dt>
                <dd>
                  {number(data.reads)} / {number(data.limits.dailyReads)}
                </dd>
              </div>
              <div>
                <dt>Écritures aujourd’hui</dt>
                <dd>
                  {number(data.writes)} / {number(data.limits.dailyWrites)}
                </dd>
              </div>
            </dl>
            <p>
              Les budgets se renouvellent à minuit UTC. La consultation des
              originaux reste disponible.
            </p>
          </details>
        </>
      ) : (
        <p role="status">
          {error
            ? "L’état de l’index est momentanément indisponible."
            : "Chargement de l’index…"}
        </p>
      )}
      {error && (
        <button className="button" onClick={() => setRefresh((n) => n + 1)}>
          Actualiser
        </button>
      )}
    </section>
  );
}
