"use client";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { CatalogDocument, Overview } from "../shared/types.ts";
import { Highlight } from "./ReadingTools.tsx";

import { ArrowUpRight, BookOpen, Plus, RefreshCw } from "lucide-react";

import { AppLink, LinkProgress } from "./AppLink.tsx";
import { type DataState, usePublicDemo } from "./data.tsx";

export const categories = {
  travaux: "Travaux",
  resultats: "Résultats",
  hypotheses: "Hypothèses",
  sources: "Sources",
  veille: "Veille",
  plan: "Plan de recherche",
  correspondance: "Correspondance",
};
export const date = (value: string | null | undefined, full = false) =>
  value
    ? new Intl.DateTimeFormat("fr-FR", {
        dateStyle: full ? "long" : "medium",
        timeZone: "Europe/Paris",
      }).format(new Date(value.length === 10 ? value + "T12:00:00Z" : value))
    : "Non renseignée";
export const time = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat("fr-FR", {
        timeStyle: "short",
        timeZone: "Europe/Paris",
      }).format(new Date(value))
    : "—";
export const bytes = (n: number) =>
  n < 1024
    ? `${n} o`
    : n < 1048576
      ? `${Math.round(n / 1024)} Ko`
      : `${(n / 1048576).toFixed(1)} Mo`;
export function State<T>({
  state,
  children,
}: {
  state: DataState<T>;
  children: (data: T) => ReactNode;
}) {
  if (state.loading)
    return (
      <div className="loading" role="status">
        <RefreshCw size={18} className="spin" /> Chargement des archives…
      </div>
    );
  if (state.error)
    return (
      <div className="notice error" role="alert">
        {state.error}{" "}
        <button onClick={() => location.reload()}>Réessayer</button>
      </div>
    );
  return state.data === null ? null : children(state.data);
}
export function Empty({
  title,
  children,
  icon: Icon = BookOpen,
  action = true,
}: {
  title: string;
  children: ReactNode;
  icon?: LucideIcon;
  action?: boolean;
}) {
  const demo = usePublicDemo();
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={28} strokeWidth={1.3} />
      </div>
      <h2>{title}</h2>
      <p>{children}</p>
      {action && !demo && (
        <AppLink className="button" href="/administration">
          <Plus size={16} />
          Importer des documents
        </AppLink>
      )}
    </div>
  );
}
export function DocumentCard({
  doc,
  highlight,
}: {
  doc: CatalogDocument;
  highlight?: string;
}) {
  return (
    <AppLink href={doc.href} className="document-card" progress={false}>
      <div className="card-top">
        <span className="category">{categories[doc.category]}</span>
        <span className="card-indicator">
          <LinkProgress>
            <ArrowUpRight size={19} />
          </LinkProgress>
        </span>
      </div>
      <h3>{doc.title}</h3>
      <p>
        <Highlight
          text={doc.excerpt || `Fichier original à consulter · ${doc.filename}`}
          query={highlight}
        />
      </p>
      <div className="card-footer">
        <span>
          {doc.source_date
            ? date(doc.source_date)
            : `Importé le ${date(doc.imported_at)}`}
        </span>
        <span>v{doc.version}</span>
      </div>
    </AppLink>
  );
}
export function PageTitle({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="page-title">
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  );
}

export type OverviewProps = { overview: DataState<Overview>; refresh: number };
export type AdminProps = OverviewProps & { changed: () => void };
