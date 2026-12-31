"use client";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../shared/branding.ts";
import { errorMessage } from "../shared/errors.ts";
import type { DocumentDetail } from "../shared/types.ts";

import { memo, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { previewKind } from "../shared/file-preview.ts";

const TextDocument = dynamic(() =>
  import("./FilePreview.tsx").then((m) => m.NoteTextPreview),
);

import { compareDocumentLines } from "./document-diff.ts";
import { ChevronLeft, Download, ExternalLink, History } from "lucide-react";
import Markdown from "react-markdown";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";

import { corpusUrl, resolveCorpusLink } from "../shared/corpus.ts";
import { ReadingOutline, rehypeHighlight } from "./ReadingTools.tsx";
import { MarkdownTable } from "./MarkdownTable.tsx";

import { useRouter } from "next/navigation";
import { applicationHref } from "../shared/navigation.ts";
import { AppLink } from "./AppLink.tsx";
import { api, useData, useRefresh } from "./data.tsx";
import { bytes, categories, date, Empty, State, time } from "./ui.tsx";

const differencePrefixes = { added: "+ ", removed: "− ", unchanged: "  " };

// Reading a long text again takes about a second: only do it when it changes.
const NoteMarkdown = memo(function NoteMarkdown({
  body,
  filename,
  linkRoots,
  highlight,
}: {
  body: string;
  filename: string;
  linkRoots?: readonly string[];
  highlight: string;
}) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSlug, [rehypeHighlight, { query: highlight }]]}
        skipHtml
        components={{
          table: MarkdownTable,
          img: ({ alt }) => (
            <span className="image-reference">
              [Illustration référencée : {alt || "sans légende"} — consulter le
              fichier original]
            </span>
          ),
          a: ({ href, children }) => {
            const route = applicationHref(href || "");
            if (route || (href?.startsWith("#") && !href.startsWith("#/")))
              return <AppLink href={route || href}>{children}</AppLink>;
            const ref = resolveCorpusLink(filename, href || "", linkRoots);
            return (
              <AppLink
                href={
                  ref
                    ? corpusUrl(ref.path) +
                      `&fragment=${encodeURIComponent(ref.fragment)}`
                    : href
                }
                target={ref ? undefined : "_blank"}
                rel="noopener noreferrer"
              >
                {children}
              </AppLink>
            );
          },
        }}
      >
        {body}
      </Markdown>
    </div>
  );
});

const VersionComparison = memo(function VersionComparison({
  version,
  previous,
  current,
}: {
  version: number;
  previous: string;
  current: string;
}) {
  const parts = compareDocumentLines(previous, current);
  return (
    <>
      <h2>Différences avec la version {version}</h2>
      {parts ? (
        <>
          <p className="muted">Ajouts en vert (+), retraits en rouge (−).</p>
          <pre className="diff">
            {parts.map((part, i) => (
              <span
                key={i}
                className={part.kind === "unchanged" ? "" : part.kind}
              >
                {part.value
                  .split("\n")
                  .map((line) => `${differencePrefixes[part.kind]}${line}\n`)
                  .join("")}
              </span>
            ))}
          </pre>
        </>
      ) : (
        <p>
          Ces versions sont trop différentes pour être comparées ici.
          Téléchargez leurs fichiers originaux pour les comparer.
        </p>
      )}
    </>
  );
});

export function Reader({ id, query }: { id: string; query?: string }) {
  const { refresh } = useRefresh();
  const router = useRouter();
  const version = new URLSearchParams(query).get("version");
  const detailPath = `/api/documents/${encodeURIComponent(id)}`;
  const metadataQuery = new URLSearchParams({
    ...Object.fromEntries(new URLSearchParams(query)),
    metadata: "1",
  });
  const metadata = useData<DocumentDetail>(
    `${detailPath}?${metadataQuery}`,
    refresh,
  );
  const contentPath = `${detailPath}${version ? `?version=${encodeURIComponent(version)}` : ""}`;
  const { data: latest, error: refused } = metadata;
  // The metadata tells when the text changes, without sending it every minute.
  // Once it is refused, ask for the text too: it may have been withdrawn.
  const content = useData<DocumentDetail>(
    latest || refused ? contentPath : null,
    refresh,
    latest ? JSON.stringify([latest.version, latest.hash]) : undefined,
  );
  const text = content.data;
  const state =
    text && latest?.version === text.version
      ? {
          ...content,
          data: { ...latest, body: text.body, linkRoots: text.linkRoots },
        }
      : text || content.error
        ? content
        : metadata;
  const highlight = new URLSearchParams(query).get("highlight") || "";
  const [compare, setCompare] = useState(false),
    [previous, setPrevious] = useState<DocumentDetail | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    setCompare(false);
    setPrevious(null);
    setError("");
  }, [id, version]);
  const positioned = useRef("");
  useEffect(() => {
    // Only when the text arrives: a refresh must not move the reader.
    if (!content.data || positioned.current === contentPath) return;
    positioned.current = contentPath;
    if (location.hash && !location.hash.startsWith("#/")) {
      try {
        document
          .getElementById(decodeURIComponent(location.hash.slice(1)))
          ?.scrollIntoView();
      } catch {
        /* malformed old fragment */
      }
    }
  }, [content.data, contentPath]);
  async function toggle(doc: DocumentDetail) {
    setError("");
    if (compare) {
      setCompare(false);
      return;
    }
    try {
      setPrevious(
        await api<DocumentDetail>(
          `/api/documents/${id}?version=${doc.version - 1}`,
        ),
      );
      setCompare(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <>
      <AppLink href="/documents" className="back">
        <ChevronLeft size={17} />
        Les documents
      </AppLink>
      <State state={state}>
        {(doc) => (
          <>
            <div className="reader-heading">
              <span className="eyebrow">
                {categories[doc.category]} · VERSION {doc.version}
              </span>
              <h1>{doc.title}</h1>
            </div>
            <div className="reader-layout">
              <article className="paper">
                {error && (
                  <div className="notice error" role="alert">
                    {error}
                  </div>
                )}
                {compare && previous ? (
                  <VersionComparison
                    version={previous.version}
                    previous={previous.body}
                    current={doc.body}
                  />
                ) : content.loading ? (
                  <p role="status">Chargement du texte…</p>
                ) : doc.body && previewKind(doc.filename) === "text" ? (
                  <TextDocument
                    key={`${id}:${doc.version}`}
                    path={doc.filename}
                    body={doc.body}
                    highlight={highlight}
                  />
                ) : doc.body ? (
                  <ReadingOutline contentKey={doc.body}>
                    <NoteMarkdown
                      body={doc.body}
                      filename={doc.filename}
                      linkRoots={doc.linkRoots}
                      highlight={highlight}
                    />
                  </ReadingOutline>
                ) : (
                  <Empty title="Consulter le fichier original" action={false}>
                    Ce document ({doc.filename}) est conservé dans son format
                    d’origine. Son contenu n’est pas indexé en texte.
                    <br />
                    <AppLink
                      className="button"
                      href={`/api/documents/${id}/download/${doc.version}`}
                    >
                      <Download size={16} />
                      Télécharger · {bytes(doc.bytes)}
                    </AppLink>
                  </Empty>
                )}
              </article>
              <aside className="reader-meta">
                <h2>À propos de cette version</h2>
                <dl>
                  <dt>Source</dt>
                  <dd>
                    {doc.origin === LEGACY_LIBRARY_IMPORT_ORIGIN
                      ? FILE_IMPORT_ORIGIN
                      : doc.origin}
                  </dd>
                  <dt>Date du document</dt>
                  <dd>{date(doc.source_date)}</dd>
                  <dt>Importé le</dt>
                  <dd>
                    {date(doc.imported_at)} à {time(doc.imported_at)}
                  </dd>
                  <dt>Fichier original</dt>
                  <dd>
                    {doc.filename}
                    <small>{bytes(doc.bytes)}</small>
                  </dd>
                </dl>
                {doc.source_url && (
                  <AppLink
                    href={doc.source_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-link"
                  >
                    Ouvrir la source
                    <ExternalLink size={15} />
                  </AppLink>
                )}
                <hr />
                <label htmlFor="versions">Historique des versions</label>
                <select
                  id="versions"
                  value={doc.version}
                  onChange={(e) => {
                    router.push(
                      `/documents/${encodeURIComponent(id)}?version=${e.target.value}`,
                    );
                  }}
                >
                  {doc.versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      Version {v.version} · {date(v.imported_at)}
                    </option>
                  ))}
                </select>
                {doc.version > 1 && doc.body && (
                  <button className="button full" onClick={() => toggle(doc)}>
                    <History size={16} />
                    {compare ? "Lire le document" : "Comparer à la précédente"}
                  </button>
                )}
                <AppLink
                  className="button full"
                  href={`/api/documents/${id}/download/${doc.version}`}
                >
                  <Download size={16} />
                  Fichier original
                </AppLink>
              </aside>
            </div>
          </>
        )}
      </State>
    </>
  );
}
