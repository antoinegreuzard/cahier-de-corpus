"use client";
import React, { memo, useMemo, useState, type ReactNode } from "react";
import Papa from "papaparse";
import { createLowlight } from "lowlight";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import cpp from "highlight.js/lib/languages/cpp";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import type { RootContent } from "hast";
import type {
  DocBlock,
  DocParagraph,
  FilePreview as Preview,
} from "../shared/file-preview.ts";
import { fileFormat, fold, NO_EXTENSION } from "../shared/search.ts";
import { prettyJson } from "../shared/structured-text.ts";
import { textExcerpt } from "../shared/file-preview.ts";
import { corpusFileUrl } from "../shared/page-paths.ts";
import { MarkdownTable } from "./MarkdownTable.tsx";
import { Highlight } from "./ReadingTools.tsx";
import { useData } from "./data.tsx";

const syntax = createLowlight({ python, bash, cpp, javascript, json, css });
const languages: Record<string, string> = {
  py: "python",
  sh: "bash",
  cpp: "cpp",
  hpp: "cpp",
  cjs: "javascript",
  js: "javascript",
  json: "json",
  css: "css",
};

export default function FilePreview({
  path,
  snapshot,
  member,
  highlight,
}: {
  path: string;
  snapshot: string;
  member: string;
  highlight: string;
}) {
  const { data, error } = useData<Preview>(
    corpusFileUrl(path, snapshot, "preview", member),
  );
  if (error)
    return (
      <p className="notice error" role="alert">
        L’aperçu n’a pas pu être chargé. {error} Le téléchargement reste
        disponible.
      </p>
    );
  if (!data) return <p role="status">Préparation de l’aperçu…</p>;
  if (data.kind === "unavailable")
    return <p className="notice">{data.reason}</p>;
  if (data.kind === "docx")
    return <WordDocument blocks={data.blocks} highlight={highlight} />;
  return (
    <TextDocument
      path={member || path}
      body={data.body}
      truncated={data.truncated}
      encoding={data.encoding}
      highlight={highlight}
    />
  );
}

function Pagination({
  page,
  total,
  size,
  setPage,
  label,
}: {
  page: number;
  total: number;
  size: number;
  setPage: (page: number) => void;
  label: string;
}) {
  return (
    <nav className="preview-pages" aria-label={label}>
      <button disabled={page === 0} onClick={() => setPage(page - 1)}>
        Précédent
      </button>
      <span role="status">
        {total ? page * size + 1 : 0}–{Math.min((page + 1) * size, total)} /{" "}
        {total}
      </span>
      <button
        disabled={(page + 1) * size >= total}
        onClick={() => setPage(page + 1)}
      >
        Suivant
      </button>
    </nav>
  );
}

function tokens(nodes: RootContent[], highlight: string): ReactNode {
  return nodes.map((node, i) =>
    node.type === "text" ? (
      <Highlight key={i} text={node.value} query={highlight} />
    ) : node.type === "element" ? (
      <span
        key={i}
        className={
          Array.isArray(node.properties.className)
            ? node.properties.className.join(" ")
            : undefined
        }
      >
        {tokens(node.children, highlight)}
      </span>
    ) : null,
  );
}

function CodeText({
  body,
  language,
  highlight = "",
}: {
  body: string;
  language?: string;
  highlight?: string;
}) {
  const [page, setPage] = useState(0);
  const [wrap, setWrap] = useState(false);
  const lines = useMemo(() => body.split(/\r\n|\n|\r/), [body]);
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(lines.length / 100) - 1),
  );
  const visible = lines.slice(current * 100, (current + 1) * 100).join("\n");
  const colored = useMemo(() => {
    if (!language || visible.length > 32000) return null;
    try {
      return syntax.highlight(language, visible).children;
    } catch {
      return null;
    }
  }, [language, visible]);
  return (
    <>
      <div className="preview-toolbar">
        <span>
          {language ? `Code ${language}` : "Texte"} ·{" "}
          {lines.length.toLocaleString("fr-FR")} lignes
        </span>
        <label className="preview-check">
          <input
            type="checkbox"
            checked={wrap}
            onChange={(e) => setWrap(e.target.checked)}
          />{" "}
          Retour à la ligne
        </label>
      </div>
      <div
        className={`source-preview ${wrap ? "source-wrap" : ""}`}
        tabIndex={0}
        role="region"
        aria-label="Contenu du fichier"
      >
        <pre className="source-numbers" aria-hidden="true">
          {lines
            .slice(current * 100, (current + 1) * 100)
            .map((_, i) => current * 100 + i + 1)
            .join("\n")}
        </pre>
        <pre>
          <code>
            {colored ? (
              tokens(colored, highlight)
            ) : (
              <Highlight text={visible} query={highlight} />
            )}
          </code>
        </pre>
      </div>
      {lines.length > 100 && (
        <Pagination
          page={current}
          total={lines.length}
          size={100}
          setPage={setPage}
          label="Pages du texte"
        />
      )}
    </>
  );
}

function CsvTable({
  body,
  truncated,
  highlight,
}: {
  body: string;
  truncated: boolean;
  highlight: string;
}) {
  const [delimiter, setDelimiter] = useState("");
  const [header, setHeader] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState(-1);
  const [descending, setDescending] = useState(false);
  const [page, setPage] = useState(0);
  const parsed = useMemo(
    () =>
      Papa.parse<string[]>(body, {
        delimiter,
        preview: 5002,
        skipEmptyLines: "greedy",
      }),
    [body, delimiter],
  );
  const original = parsed.data;
  const rows = useMemo(() => {
    const start = header ? 1 : 0;
    // A prefix may end inside a quoted field: don't present that final record
    // as a complete observation. Original bytes remain downloadable.
    const data = original.slice(
      start,
      Math.min(
        5000 + start,
        original.length - (truncated && !parsed.meta.truncated ? 1 : 0),
      ),
    );
    const result = data.filter(
      (row) => !query || fold(row.join(" ")).includes(fold(query)),
    );
    if (sort >= 0) {
      const collator = new Intl.Collator("fr", { numeric: true });
      result.sort(
        (a, b) =>
          collator.compare(a[sort] || "", b[sort] || "") *
          (descending ? -1 : 1),
      );
    }
    return result;
  }, [
    original,
    header,
    truncated,
    parsed.meta.truncated,
    query,
    sort,
    descending,
  ]);
  const columns = Math.min(
    64,
    Math.max(0, ...original.map((row) => row.length)),
  );
  const headings = Array.from({ length: columns }, (_, i) =>
    header ? original[0]?.[i] || `Colonne ${i + 1}` : `Colonne ${i + 1}`,
  );
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / 50) - 1));
  return (
    <>
      <div className="preview-toolbar preview-filters">
        <label>
          Filtrer les lignes
          <input
            type="search"
            value={query}
            maxLength={150}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <label>
          Séparateur
          <select
            value={delimiter}
            onChange={(e) => {
              setDelimiter(e.target.value);
              setSort(-1);
              setPage(0);
            }}
          >
            <option value="">Automatique</option>
            <option value=",">Virgule</option>
            <option value=";">Point-virgule</option>
            <option value={"\t"}>Tabulation</option>
            <option value="|">Barre verticale</option>
          </select>
        </label>
        <label>
          Trier les lignes
          <select
            value={sort}
            onChange={(e) => {
              setSort(Number(e.target.value));
              setPage(0);
            }}
          >
            <option value={-1}>Ordre du fichier</option>
            {headings.map((h, i) => (
              <option key={i} value={i}>
                {h.slice(0, 80)}
              </option>
            ))}
          </select>
        </label>
        <label className="preview-check">
          <input
            type="checkbox"
            checked={header}
            onChange={(e) => {
              setHeader(e.target.checked);
              setPage(0);
            }}
          />{" "}
          Première ligne : en-têtes
        </label>
        {sort >= 0 && (
          <button
            aria-pressed={descending}
            onClick={() => {
              setDescending(!descending);
              setPage(0);
            }}
          >
            Ordre {descending ? "décroissant" : "croissant"}
          </button>
        )}
      </div>
      {!!parsed.errors.length && (
        <p className="notice">
          Le CSV contient des lignes ambiguës ou incomplètes. Vérifiez le
          séparateur ou consultez le texte brut.
        </p>
      )}
      {(original.length > 5000 + (header ? 1 : 0) ||
        original.some((r) => r.length > 64)) && (
        <p className="notice">
          Le tableau est limité aux 5 000 premières lignes et 64 premières
          colonnes.
        </p>
      )}
      {rows.length ? (
        <div className="preview-table">
          <MarkdownTable>
            <caption>
              {rows.length.toLocaleString("fr-FR")} lignes
              {query ? " correspondant au filtre" : " dans l’aperçu"}
            </caption>
            <thead>
              <tr>
                {headings.map((h, i) => (
                  <th key={i} scope="col">
                    <Highlight text={h} query={highlight} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows
                .slice(current * 50, (current + 1) * 50)
                .map((row, index) => (
                  <tr key={index}>
                    {headings.map((_, i) => (
                      <td key={i}>
                        <Highlight text={row[i] || ""} query={highlight} />
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </MarkdownTable>
        </div>
      ) : (
        <p role="status">
          Aucune ligne à afficher{query ? " pour ce filtre" : ""}.
        </p>
      )}
      <Pagination
        page={current}
        total={rows.length}
        size={50}
        setPage={setPage}
        label="Pages du tableau CSV"
      />
    </>
  );
}

function JsonLines({
  body,
  truncated,
  highlight,
}: {
  body: string;
  truncated: boolean;
  highlight: string;
}) {
  const [page, setPage] = useState(0);
  const lines = useMemo(() => {
    const all = body.split(/\r\n|\n|\r/);
    if (truncated) all.pop();
    return all
      .map((text, i) => ({ text, number: i + 1 }))
      .filter((line) => line.text.trim());
  }, [body, truncated]);
  return (
    <div className="json-records">
      <p>{lines.length} entrées JSONL dans l’aperçu.</p>
      {lines.slice(page * 20, (page + 1) * 20).map((line) => (
        <JsonRecord
          key={line.number}
          text={line.text}
          number={line.number}
          highlight={highlight}
        />
      ))}
      {lines.length > 20 && (
        <Pagination
          page={page}
          total={lines.length}
          size={20}
          setPage={setPage}
          label="Pages des entrées JSONL"
        />
      )}
    </div>
  );
}
function JsonRecord({
  text,
  number,
  highlight,
}: {
  text: string;
  number: number;
  highlight: string;
}) {
  const [open, setOpen] = useState(false);
  const pretty = useMemo(() => prettyJson(text), [text]);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Ligne {number}
        {pretty === null ? " · JSON invalide" : ""}
        <span>
          <Highlight text={text.slice(0, 100)} query={highlight} />
        </span>
      </summary>
      {open && (
        <CodeText body={pretty ?? text} language="json" highlight={highlight} />
      )}
    </details>
  );
}

export const NoteTextPreview = memo(function NoteTextPreview({
  path,
  body,
  highlight,
}: {
  path: string;
  body: string;
  highlight: string;
}) {
  const excerpt = useMemo(() => textExcerpt(body), [body]);
  return <TextDocument path={path} {...excerpt} highlight={highlight} />;
});

function TextDocument({
  path,
  body,
  truncated = false,
  encoding = "UTF-8",
  highlight = "",
}: {
  path: string;
  body: string;
  truncated?: boolean;
  encoding?: string;
  highlight?: string;
}) {
  const format = fileFormat(path);
  const [raw, setRaw] = useState(false);
  const structured = ["csv", "json", "jsonl"].includes(format);
  const pretty = useMemo(
    () => (format === "json" && !truncated ? prettyJson(body) : null),
    [body, format, truncated],
  );
  return (
    <section className="file-preview" aria-label="Aperçu du fichier">
      <div className="preview-heading">
        <strong>
          {format === NO_EXTENSION
            ? "Fichier sans extension"
            : format.toUpperCase()}{" "}
          <small>· {encoding}</small>
        </strong>
        {structured && (
          <button aria-pressed={raw} onClick={() => setRaw(!raw)}>
            {raw ? "Afficher l’aperçu" : "Texte brut"}
          </button>
        )}
      </div>
      {truncated && (
        <p className="notice">
          Aperçu partiel : seul le premier Mio est chargé. Téléchargez
          l’original pour consulter la totalité du fichier.
        </p>
      )}
      {!body ? (
        <p>Ce fichier est vide.</p>
      ) : !raw && format === "csv" ? (
        <CsvTable body={body} truncated={truncated} highlight={highlight} />
      ) : !raw && format === "jsonl" ? (
        <JsonLines body={body} truncated={truncated} highlight={highlight} />
      ) : (
        <>
          {!raw && format === "json" && pretty === null && (
            <p className="notice">
              Le JSON est incomplet, invalide ou trop volumineux pour être mis
              en forme. Le texte original est affiché.
            </p>
          )}
          <CodeText
            key={raw ? "raw" : "formatted"}
            body={!raw && pretty !== null ? pretty : body}
            language={languages[format]}
            highlight={highlight}
          />
        </>
      )}
    </section>
  );
}

function WordParagraph({
  value,
  highlight,
}: {
  value: DocParagraph;
  highlight: string;
}) {
  const content = value.runs.map((run, i) => {
    let text: ReactNode = <Highlight text={run.text} query={highlight} />;
    if (run.bold) text = <strong>{text}</strong>;
    if (run.italic) text = <em>{text}</em>;
    return <React.Fragment key={i}>{text}</React.Fragment>;
  });
  if (value.heading)
    return React.createElement(`h${Math.max(2, value.heading)}`, {}, content);
  return (
    <p className={value.list ? "word-list-item" : undefined}>
      {value.list && <span aria-hidden="true">• </span>}
      {content}
    </p>
  );
}
function WordDocument({
  blocks,
  highlight,
}: {
  blocks: DocBlock[];
  highlight: string;
}) {
  const [page, setPage] = useState(0);
  return (
    <section className="file-preview" aria-label="Aperçu DOCX">
      <div className="preview-heading">
        <strong>Document Word</strong>
        <span>Lecture simplifiée</span>
      </div>
      <p className="preview-note">
        Texte, titres, emphases et tableaux. Les images, la pagination, la
        numérotation et la mise en page exacte sont à consulter dans l’original.
      </p>
      <div className="word-preview markdown">
        {blocks.length ? (
          blocks.slice(page * 100, (page + 1) * 100).map((block, i) =>
            block.kind === "paragraph" ? (
              <WordParagraph key={i} value={block} highlight={highlight} />
            ) : (
              <MarkdownTable key={i}>
                <caption>Tableau du document</caption>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => (
                        <td key={c}>
                          {cell.map((p, n) => (
                            <WordParagraph
                              key={n}
                              value={p}
                              highlight={highlight}
                            />
                          ))}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </MarkdownTable>
            ),
          )
        ) : (
          <p>
            Aucun texte lisible dans ce document. Consultez l’original pour ses
            illustrations ou objets incorporés.
          </p>
        )}
      </div>
      {blocks.length > 100 && (
        <Pagination
          page={page}
          total={blocks.length}
          size={100}
          setPage={setPage}
          label="Pages de l’aperçu DOCX"
        />
      )}
    </section>
  );
}
