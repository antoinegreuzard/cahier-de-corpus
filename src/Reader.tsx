"use client";
import {
  FILE_IMPORT_ORIGIN,
  LEGACY_LIBRARY_IMPORT_ORIGIN,
} from "../shared/branding.ts";
import { errorMessage } from "../shared/errors.ts";
import type { DocumentDetail } from "../shared/types.ts";

import React, { useEffect, useState } from "react";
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
  const content = useData<DocumentDetail>(
    `${detailPath}${version ? `?version=${encodeURIComponent(version)}` : ""}`,
    refresh,
  );
  const state = content.data || content.error ? content : metadata;
  const [compare, setCompare] = useState(false),
    [previous, setPrevious] = useState<DocumentDetail | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    setCompare(false);
    setPrevious(null);
    setError("");
  }, [id, version]);
  useEffect(() => {
    if (content.data && location.hash && !location.hash.startsWith("#/")) {
      try {
        document
          .getElementById(decodeURIComponent(location.hash.slice(1)))
          ?.scrollIntoView();
      } catch {
        /* malformed old fragment */
      }
    }
  }, [content.data]);
  async function toggle(doc: DocumentDetail) {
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
                {error && <div className="notice error">{error}</div>}
                {compare && previous ? (
                  <>
                    <h2>Différences avec la version {previous.version}</h2>
                    <p className="muted">
                      Ajouts en vert (+), retraits en rouge (−).
                    </p>
                    <pre className="diff">
                      {compareDocumentLines(previous.body, doc.body).map(
                        (part, i) => (
                          <span
                            key={i}
                            className={
                              part.kind === "unchanged" ? "" : part.kind
                            }
                          >
                            {part.value.split("\n").map((line, j) => (
                              <React.Fragment key={j}>
                                {differencePrefixes[part.kind]}
                                {line}
                                {"\n"}
                              </React.Fragment>
                            ))}
                          </span>
                        ),
                      )}
                    </pre>
                  </>
                ) : content.loading ? (
                  <p role="status">Chargement du texte…</p>
                ) : doc.body && previewKind(doc.filename) === "text" ? (
                  <TextDocument
                    key={`${id}:${doc.version}`}
                    path={doc.filename}
                    body={doc.body}
                    highlight={
                      new URLSearchParams(query).get("highlight") || ""
                    }
                  />
                ) : doc.body ? (
                  <ReadingOutline contentKey={doc.body}>
                    <div className="markdown">
                      <Markdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[
                          rehypeSlug,
                          [
                            rehypeHighlight,
                            {
                              query:
                                new URLSearchParams(query).get("highlight") ||
                                "",
                            },
                          ],
                        ]}
                        skipHtml
                        components={{
                          table: MarkdownTable,
                          img: ({ alt }) => (
                            <span className="image-reference">
                              [Illustration référencée : {alt || "sans légende"}{" "}
                              — consulter le fichier original]
                            </span>
                          ),
                          a: ({ href, children }) =>
                            href?.startsWith("#") && !href.startsWith("#/") ? (
                              <AppLink href={href}>{children}</AppLink>
                            ) : applicationHref(href || "") ? (
                              <AppLink href={applicationHref(href || "")!}>
                                {children}
                              </AppLink>
                            ) : (
                              <AppLink
                                href={
                                  resolveCorpusLink(doc.filename, href || "")
                                    ? corpusUrl(
                                        resolveCorpusLink(
                                          doc.filename,
                                          href || "",
                                        )!.path,
                                      ) +
                                      `&fragment=${encodeURIComponent(resolveCorpusLink(doc.filename, href || "")!.fragment)}`
                                    : href
                                }
                                target={
                                  resolveCorpusLink(doc.filename, href || "")
                                    ? undefined
                                    : "_blank"
                                }
                                rel="noopener noreferrer"
                              >
                                {children}
                              </AppLink>
                            ),
                        }}
                      >
                        {doc.body}
                      </Markdown>
                    </div>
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
