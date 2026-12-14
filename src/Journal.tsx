"use client";
import type {
  PublicationFeed,
  PublicationItems,
  PublicationSummary,
} from "../shared/types.ts";

import { useEffect, useState } from "react";

import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  Clock3,
  History,
  Newspaper,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";

import { AppLink } from "./AppLink.tsx";
import { useData, usePageData } from "./data.tsx";
import { date, Empty, PageTitle, State, time } from "./ui.tsx";

function PublicationPages({
  offset,
  total,
  limit,
  label,
  change,
}: {
  offset: number;
  total: number;
  limit: number;
  label: string;
  change: (offset: number) => void;
}) {
  return total > limit ? (
    <nav className="corpus-pages" aria-label={label}>
      <button
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - limit))}
      >
        Précédent
      </button>
      <span>
        {offset + 1}–{Math.min(offset + limit, total)} /{" "}
        {total.toLocaleString("fr-FR")}
      </span>
      <button
        disabled={offset + limit >= total}
        onClick={() => change(offset + limit)}
      >
        Suivant
      </button>
    </nav>
  ) : null;
}
function PublicationChanges({ id, refresh }: { id: string; refresh: number }) {
  const [offset, setOffset] = useState(0);
  const state = useData<PublicationItems>(
    `/api/publication-catalog/${encodeURIComponent(id)}?offset=${offset}`,
    refresh,
  );
  return (
    <State state={state}>
      {({ items, total }) => (
        <>
          {items.map((c) => {
            const content = (
              <>
                <span
                  className={`change-symbol ${c.kind === "added" ? "new" : ""}`}
                >
                  {c.kind === "added" ? (
                    <Plus size={17} />
                  ) : c.kind === "removed" ? (
                    <X size={17} />
                  ) : (
                    <RefreshCw size={15} />
                  )}
                </span>
                <span>
                  <strong>{c.title}</strong>
                  <small>
                    {c.kind === "added"
                      ? "Ajout"
                      : c.kind === "removed"
                        ? "Retrait du corpus"
                        : "Modification"}
                    {" · "}
                    {c.previousVersion !== null && c.kind === "updated"
                      ? `v${c.previousVersion} → `
                      : ""}
                    v{c.version}
                    {!c.href && " · original purgé"}
                    {c.path.includes("/") && <> · {c.path}</>}
                  </small>
                </span>
                {c.href && <ArrowUpRight size={17} />}
              </>
            );
            return c.href ? (
              <AppLink key={c.id} href={c.href} className="change">
                {content}
              </AppLink>
            ) : (
              <div key={c.id} className="change">
                {content}
              </div>
            );
          })}
          <PublicationPages
            offset={offset}
            total={total}
            limit={50}
            label="Pages des changements"
            change={setOffset}
          />
        </>
      )}
    </State>
  );
}
function PublicationDetail({
  refresh,
  publication,
  initialOpen,
}: {
  refresh: number;
  publication: PublicationSummary;
  initialOpen: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const id = `changes-${publication.id}`;
  return (
    <>
      <button
        className="text-link publication-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <History size={17} />
        {open ? "Masquer le détail" : "Afficher le détail des fichiers"}
      </button>
      <div id={id}>
        {open && <PublicationChanges id={publication.id} refresh={refresh} />}
      </div>
    </>
  );
}
export function Journal({
  history = false,
  query,
}: {
  history?: boolean;
  query?: string;
}) {
  const { overview, refresh } = usePageData();
  const selected = new URLSearchParams(query).get("publication") || "";
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [selected]);
  const state = useData<PublicationFeed>(
    `/api/publication-catalog?offset=${offset}&publication=${encodeURIComponent(selected)}`,
    refresh,
  );
  return (
    <>
      <PageTitle
        eyebrow={history ? "LA MÉMOIRE DU PROJET" : "LES NOUVELLES DU CORPUS"}
        title={history ? "L’historique" : "Le journal"}
        description={
          history
            ? "Le détail de chaque publication : fichiers ajoutés, modifiés ou retirés et accès aux versions conservées. Les dates affichées sont celles de leur mise en ligne."
            : "Le résumé des nouveautés mises en ligne, publication par publication. Ouvrez l’historique pour consulter les fichiers et les versions concernés."
        }
      />
      {selected && (
        <p>
          <AppLink className="text-link" href="/historique">
            <ChevronLeft size={17} />
            Tout l’historique
          </AppLink>
        </p>
      )}
      {!history && overview && (
        <State state={overview}>
          {(data) => (
            <div className="schedule-panel">
              <Clock3 size={23} />
              <div>
                <strong>
                  Prochaine publication automatique :{" "}
                  {date(data.nextPublication)} à 20 h
                </strong>
                <p>
                  Europe/Paris · uniquement en présence de nouveautés ·
                  publication manuelle possible
                </p>
                {data.lastCheck && (
                  <small>
                    Dernier contrôle : {date(data.lastCheck)} à{" "}
                    {time(data.lastCheck)}
                  </small>
                )}
              </div>
            </div>
          )}
        </State>
      )}
      <State state={state}>
        {({ items, total }) =>
          items.length ? (
            <>
              <div className="timeline">
                {items.map((p, i) => (
                  <section className="timeline-item" key={p.id}>
                    <div className="timeline-date">
                      <span>{date(p.date, true)}</span>
                      <small>
                        {p.source === "corpus"
                          ? "Publication du corpus"
                          : p.mode === "daily"
                            ? "Bilan quotidien"
                            : "Publication manuelle"}{" "}
                        · {time(p.created_at)} · Paris
                      </small>
                    </div>
                    <div className="publication">
                      <div className="publication-title">
                        <h2>
                          {p.source === "corpus"
                            ? "Corpus publié"
                            : "Documents publiés"}
                        </h2>
                        <span className="category">
                          {p.source === "corpus" ? "CORPUS" : "CARNET"}
                        </span>
                      </div>
                      <p className="publication-summary">
                        {[
                          p.added
                            ? `${p.added.toLocaleString("fr-FR")} ajout${p.added > 1 ? "s" : ""}`
                            : "",
                          p.updated
                            ? `${p.updated.toLocaleString("fr-FR")} modification${p.updated > 1 ? "s" : ""}`
                            : "",
                          p.removed
                            ? `${p.removed.toLocaleString("fr-FR")} retrait${p.removed > 1 ? "s" : ""}`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {!history && (
                        <p className="publication-preview muted">
                          {p.preview.join(" · ")}
                          {p.added + p.updated + p.removed > p.preview.length
                            ? "…"
                            : ""}
                        </p>
                      )}
                      {p.source === "corpus" && (
                        <p className="muted">
                          {p.files.toLocaleString("fr-FR")} fichier
                          {p.files > 1 ? "s" : ""} dans cette publication.
                        </p>
                      )}
                      <div className="publication-actions">
                        {p.href && (
                          <AppLink className="text-link" href={p.href}>
                            Consulter cette publication
                            <ArrowUpRight size={17} />
                          </AppLink>
                        )}
                        {!history && (
                          <AppLink
                            className="text-link"
                            href={`/historique?publication=${encodeURIComponent(p.id)}`}
                          >
                            Voir le détail dans l’historique
                            <ArrowRight size={17} />
                          </AppLink>
                        )}
                      </div>
                      {history && (
                        <PublicationDetail
                          publication={p}
                          refresh={refresh}
                          initialOpen={i === 0}
                        />
                      )}
                    </div>
                  </section>
                ))}
              </div>
              <PublicationPages
                offset={offset}
                total={total}
                limit={20}
                label="Pages des publications"
                change={setOffset}
              />
            </>
          ) : (
            <Empty
              title={
                history
                  ? "Chaque version aura sa place."
                  : "Le premier bilan reste à écrire."
              }
              icon={history ? History : Newspaper}
            >
              Aucune publication pour le moment. Après un import, les documents
              seront publiés au prochain rendez-vous de 20 h, ou manuellement
              depuis l’administration.
            </Empty>
          )
        }
      </State>
    </>
  );
}
