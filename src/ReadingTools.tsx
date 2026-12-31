"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppLink } from "./AppLink.tsx";
import { useData } from "./data.tsx";
import { highlightParts } from "../shared/highlight.ts";
import type { IndexStatus, Relations } from "../shared/search.ts";
import { fold } from "../shared/search.ts";
import {
  indexPresentation,
  relationCoverageMessages,
} from "./index-presentation.ts";
import { CoverageDetails } from "./CoverageDetails.tsx";
import {
  ChevronDown,
  ListTree,
  Link2,
  Search,
  FileText,
  ArrowUpRight,
  Info,
} from "lucide-react";

function ReadingSummary({
  icon,
  title,
  count,
}: {
  icon: ReactNode;
  title: string;
  count?: ReactNode;
}) {
  return (
    <summary>
      {icon}
      <span className="reading-summary-text">
        <span>{title}</span>
        {count && <span className="reading-count">{count}</span>}
      </span>
      <ChevronDown
        size={17}
        className="disclosure-chevron"
        aria-hidden="true"
      />
    </summary>
  );
}

export function Highlight({ text, query }: { text: string; query?: string }) {
  return (
    <>
      {highlightParts(text, query).map((p, i) =>
        p.marked ? <mark key={i}>{p.text}</mark> : p.text,
      )}
    </>
  );
}
/**
 * The address keeps the section in its query. Opening the same section again
 * does not change it, and Next would go back to the top: scroll here instead.
 */
export const sectionLink = (id: string) => ({
  scroll: false,
  onNavigate: () => {
    const section = document.getElementById(id);
    if (section) section.scrollIntoView();
    // Like the browser, which gives this name to the top of any page.
    else if (id.toLowerCase() === "top") scrollTo(0, 0);
  },
});
// Reuse actual rehype-slug IDs, including duplicate headings, without parsing twice.
export function ReadingOutline({
  children,
  contentKey,
  sectionHref,
}: {
  children: ReactNode;
  contentKey: string;
  sectionHref?: (id: string) => string;
}) {
  const article = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [headings, setHeadings] = useState<
    { id: string; text: string; level: number }[]
  >([]);
  useEffect(() => {
    setFilter("");
    setHeadings(
      Array.from(
        article.current?.querySelectorAll(
          "h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]",
        ) || [],
      )
        .slice(0, 300)
        .map((h) => ({
          id: h.id,
          text: h.textContent || "Section",
          level: Number(h.tagName[1]),
        })),
    );
  }, [contentKey]);
  const visible = headings.filter((h) => fold(h.text).includes(fold(filter)));
  const baseLevel = Math.min(...headings.map((h) => h.level));
  return (
    <>
      <details className="reading-outline">
        <ReadingSummary
          icon={<ListTree size={19} aria-hidden="true" />}
          title="Sommaire"
          count={headings.length ? `${headings.length} sections` : undefined}
        />
        <div className="reading-tool-body">
          {headings.length > 12 && (
            <label className="compact-search">
              <Search size={16} aria-hidden="true" />
              <input
                aria-label="Filtrer le sommaire"
                placeholder="Trouver une section…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
          )}
          {headings.length ? (
            <nav aria-label="Sommaire du document">
              <ol>
                {visible.map((h) => (
                  <li key={h.id} data-depth={Math.min(3, h.level - baseLevel)}>
                    <AppLink
                      href={
                        sectionHref?.(h.id) || `#${encodeURIComponent(h.id)}`
                      }
                      {...(sectionHref ? sectionLink(h.id) : {})}
                    >
                      {h.text}
                    </AppLink>
                  </li>
                ))}
              </ol>
              {!visible.length && (
                <p className="reading-empty">Aucune section ne correspond.</p>
              )}
            </nav>
          ) : (
            <p>Ce document ne contient pas de titres de section.</p>
          )}
        </div>
      </details>
      <div ref={article}>{children}</div>
    </>
  );
}
type TextNode = {
  type: string;
  value?: string;
  children?: TextNode[];
  tagName?: string;
  properties?: Record<string, unknown>;
};
export function rehypeHighlight(options: { query?: string }) {
  return (tree: TextNode) => {
    const walk = (node: TextNode) => {
      if (!node.children || node.tagName === "mark") return;
      node.children = node.children.flatMap((child) => {
        if (child.type === "text" && child.value)
          return highlightParts(child.value, options.query).map((p) =>
            p.marked
              ? {
                  type: "element",
                  tagName: "mark",
                  properties: {},
                  children: [{ type: "text", value: p.text }],
                }
              : { type: "text", value: p.text },
          );
        walk(child);
        return [child];
      });
    };
    if (options.query) walk(tree);
  };
}
export function IndexCoverage({
  status,
  capped,
}: {
  status?: IndexStatus;
  capped?: boolean;
}) {
  if (!status) return null;
  const presentation = indexPresentation(status);
  return (
    <div className="index-coverage">
      <Info size={17} aria-hidden="true" />
      <div>
        <p role="status">
          <strong>{presentation.label}</strong> ·{" "}
          {status.cursor.toLocaleString("fr-FR")} /{" "}
          {status.total.toLocaleString("fr-FR")} fichiers examinés.
          {capped && " Plus de 2 000 résultats : précisez les termes."}
        </p>
        <p>{presentation.description}</p>
        {status.partial > 0 && (
          <p>
            Couverture partielle · {status.partial.toLocaleString("fr-FR")}{" "}
            contenus distincts analysés en partie.
          </p>
        )}
        <CoverageDetails status={status} />
      </div>
    </div>
  );
}
export function RelatedDocuments({
  path,
  snapshot,
}: {
  path: string;
  snapshot: string;
}) {
  const [direction, setDirection] = useState<"outgoing" | "incoming">(
    "outgoing",
  );
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(12);
  useEffect(() => {
    setDirection("outgoing");
    setFilter("");
    setLimit(12);
  }, [path, snapshot]);
  const { data, error } = useData<Relations | null>(
    `/api/corpus/relations?${new URLSearchParams({ path, snapshot })}`,
  );
  if (!data)
    return (
      <details className="related-documents" aria-busy={!error}>
        <ReadingSummary
          icon={<Link2 size={19} aria-hidden="true" />}
          title="Documents liés"
        />
        <p className="reading-tool-body">
          {error
            ? "Les liens documentaires sont momentanément indisponibles."
            : "Chargement des références…"}
        </p>
      </details>
    );
  const labels = {
    available: "Disponible",
    missing: "Absent de cet instantané · vérifier les ZIP",
    removed: "Retiré de cet instantané",
    unavailable: "Original non téléchargé ou indisponible",
    pruned: "Ancienne version supprimée",
  };
  const links =
    direction === "outgoing"
      ? data.outgoing
      : data.incoming.map((l) => ({
          ...l,
          state: "available" as const,
          member: undefined,
        }));
  const visible = links.filter((l) =>
    fold(l.path + " " + (l.member || "")).includes(fold(filter)),
  );
  const cautions = relationCoverageMessages(data, direction);
  return (
    <details className="related-documents">
      <ReadingSummary
        icon={<Link2 size={19} aria-hidden="true" />}
        title="Documents liés"
        count={`${data.outgoing.length} références · ${data.incoming.length} mentions`}
      />
      <div className="reading-tool-body">
        <div
          className="relation-switch"
          role="group"
          aria-label="Liens du document"
        >
          <button
            aria-pressed={direction === "outgoing"}
            onClick={() => {
              setDirection("outgoing");
              setFilter("");
              setLimit(12);
            }}
          >
            Références{" "}
            <span className="count-badge">{data.outgoing.length}</span>
          </button>
          <button
            aria-pressed={direction === "incoming"}
            onClick={() => {
              setDirection("incoming");
              setFilter("");
              setLimit(12);
            }}
          >
            Mentions <span className="count-badge">{data.incoming.length}</span>
          </button>
        </div>
        <p className="relation-description">
          {direction === "outgoing"
            ? "Les pièces auxquelles ce document renvoie."
            : "Les documents qui citent cette pièce."}
        </p>
        {cautions.map((message) => (
          <p className="reading-caution" key={message}>
            <Info size={15} aria-hidden="true" />
            {message}
          </p>
        ))}
        <CoverageDetails status={data.coverage?.index} />
        {links.length > 8 && (
          <label className="compact-search">
            <Search size={16} aria-hidden="true" />
            <input
              aria-label="Filtrer les documents liés"
              placeholder="Rechercher dans ces liens…"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setLimit(12);
              }}
            />
          </label>
        )}
        <ul className="relation-list">
          {visible.slice(0, limit).map((l, i) => (
            <li key={i}>
              <AppLink
                href={l.href}
                aria-label={
                  (l.path || "Corpus") + (l.member ? ` → ${l.member}` : "")
                }
              >
                <FileText size={18} aria-hidden="true" />
                <span className="relation-file">
                  <strong>
                    {(l.member || l.path)
                      .split("/")
                      .filter(Boolean)
                      .at(-1)
                      ?.replace(/_/g, " ") || "Corpus"}
                  </strong>
                  <small>
                    {l.member
                      ? l.path
                      : l.path.slice(0, l.path.lastIndexOf("/")) ||
                        "Racine du corpus"}
                  </small>
                </span>
                <ArrowUpRight size={16} aria-hidden="true" />
              </AppLink>
              {direction === "outgoing" && (
                <span className={`relation-status ${l.state}`}>
                  {l.member && l.state === "available"
                    ? "Archive disponible · pièce à vérifier"
                    : labels[l.state]}
                </span>
              )}
            </li>
          ))}
        </ul>
        {!visible.length && (
          <p className="reading-empty">
            {filter
              ? "Aucun lien ne correspond."
              : direction === "incoming"
                ? "Aucune mention détectée pour le moment."
                : "Aucun lien interne détecté dans la partie analysée."}
          </p>
        )}
        {visible.length > limit && (
          <button
            className="button relation-more"
            onClick={() => setLimit((n) => n + 12)}
          >
            Afficher plus de liens{" "}
            <span className="count-badge">
              {visible.length - limit} restants
            </span>
          </button>
        )}
        <p className="relation-footnote">
          Liens de l’instantané consulté. Les pièces ZIP restent rattachées à
          leur archive.
        </p>
      </div>
    </details>
  );
}
