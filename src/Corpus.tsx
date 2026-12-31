"use client";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import React, { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import {
  composed,
  corpusUrl,
  resolveCorpusLink,
  type CorpusEntry,
} from "../shared/corpus.ts";
import { corpusFileUrl, corpusSearchPath } from "../shared/page-paths.ts";
import { applicationHref } from "../shared/navigation.ts";
import { AppLink } from "./AppLink.tsx";
import { useData } from "./data.tsx";
import { MarkdownTable } from "./MarkdownTable.tsx";

import { SearchFilters, useSearchControls } from "./SearchControls.tsx";
import {
  ReadingOutline,
  sectionLink,
  Highlight,
  rehypeHighlight,
  IndexCoverage,
  RelatedDocuments,
} from "./ReadingTools.tsx";
import type { IndexStatus } from "../shared/search.ts";
import { previewKind, binaryDescription } from "../shared/file-preview.ts";

const FilePreview = dynamic(() => import("./FilePreview.tsx"), {
  loading: () => <p role="status">Chargement du lecteur…</p>,
});

type Catalog = {
  formats?: string[];
  index?: IndexStatus;
  capped?: boolean;
  snapshot: string | null;
  total: number;
  corpusTotal?: number;
  files: (CorpusEntry & { snippet?: string })[];
  folders: string[];
};
type Info = CorpusEntry & {
  snapshot: string;
  mime: string;
  linkRoots?: readonly string[];
  archivePath?: string;
  neighbors?: { previous: string | null; next: string | null };
  history: { snapshot: string; path: string; version: number }[];
};
const url = corpusFileUrl;
function useCorpus<T>(path: string) {
  return useData<T>(path);
}
export function CorpusPage({ query = "" }: { query?: string }) {
  const params = new URLSearchParams(query);
  const path = params.get("path") || "";
  const snapshot = params.get("snapshot") || "";
  return path && !path.endsWith("/") ? (
    <CorpusReader
      key={path + snapshot + params.get("member")}
      path={path}
      snapshot={snapshot}
      member={params.get("member") || ""}
      fragment={params.get("fragment") || ""}
      highlight={params.get("highlight") || ""}
    />
  ) : (
    <CorpusBrowser prefix={path} snapshot={snapshot} query={query} />
  );
}
function CorpusBrowser({
  prefix,
  snapshot,
  query,
}: {
  prefix: string;
  snapshot: string;
  query: string;
}) {
  const { params, search, setSearch, change, reset, offset } =
    useSearchControls(query);
  const { data, error } = useCorpus<Catalog>(corpusSearchPath(query));
  // Stored names may use another form of accents than the address.
  const within = (path: string) =>
    composed(path).slice(composed(prefix).length);
  return (
    <>
      <div className="page-title">
        <span className="eyebrow">BIBLIOTHÈQUE COMPLÈTE</span>
        <h1>Le corpus</h1>
        <p>
          Documents, sources, atlas et archives, dans leur arborescence
          d’origine.
        </p>
      </div>
      <nav aria-label="Chemin du dossier" className="corpus-breadcrumb">
        <AppLink href={corpusUrl("", snapshot)}>Corpus</AppLink>
        {prefix
          .split("/")
          .filter(Boolean)
          .map((part, i, parts) => (
            <React.Fragment key={i}>
              {" "}
              /{" "}
              <AppLink
                href={corpusUrl(
                  parts.slice(0, i + 1).join("/") + "/",
                  snapshot,
                )}
              >
                {part}
              </AppLink>
            </React.Fragment>
          ))}
      </nav>
      <label className="corpus-search">
        Rechercher dans ce dossier
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          type="search"
        />
      </label>
      <SearchFilters
        params={params}
        change={change}
        reset={reset}
        formats={data?.formats}
      />
      <IndexCoverage status={data?.index} capped={data?.capped} />
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">Chargement du dossier…</p>
      ) : !data.snapshot ? (
        <p>
          Le premier transfert complet n’est pas encore publié.{" "}
          <AppLink href="/documents">
            Consulter les documents déjà publiés
          </AppLink>
          .
        </p>
      ) : (
        <>
          <p>{data.corpusTotal} fichiers dans le corpus publié.</p>
          <ul className="corpus-list">
            {data.folders.map((folder) => (
              <li key={folder}>
                <AppLink href={corpusUrl(folder, data.snapshot!)}>
                  📁 {within(folder)}
                </AppLink>
              </li>
            ))}
            {data.files.map((f) => (
              <li key={f.libraryId}>
                <AppLink
                  href={
                    corpusUrl(f.path, data.snapshot!) +
                    (params.get("scope") === "content" && search
                      ? `&highlight=${encodeURIComponent(search)}`
                      : "")
                  }
                >
                  {within(f.path)}
                </AppLink>
                {f.snippet && (
                  <p className="search-snippet">
                    <Highlight text={f.snippet} query={search} />
                  </p>
                )}
                <small>
                  {(f.bytes / 1024).toLocaleString("fr-FR", {
                    maximumFractionDigits: 0,
                  })}{" "}
                  Ko · version {f.version}
                </small>
              </li>
            ))}
          </ul>
          {!data.total && !data.folders.length && <p>Aucun fichier trouvé.</p>}
          <div className="corpus-pages">
            <button
              disabled={!offset}
              onClick={() =>
                change("offset", String(Math.max(0, offset - 100)))
              }
            >
              Précédent
            </button>
            <span>
              {Math.min(offset + 1, data.total)}–
              {Math.min(offset + 100, data.total)} / {data.total}
            </span>
            <button
              disabled={offset + 100 >= data.total}
              onClick={() => change("offset", String(offset + 100))}
            >
              Suivant
            </button>
          </div>
        </>
      )}
    </>
  );
}
function CorpusReader({
  path,
  snapshot,
  fragment,
  member,
  highlight,
}: {
  path: string;
  snapshot: string;
  fragment: string;
  member: string;
  highlight: string;
}) {
  const router = useRouter();
  const { data, error } = useCorpus<Info>(url(path, snapshot, "info", member));
  const frame = useRef<HTMLIFrameElement>(null);
  const snap = data?.snapshot || snapshot;
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      if (
        e.data?.type === "cahier-app-link" &&
        typeof e.data.href === "string"
      ) {
        const href = applicationHref(e.data.href);
        if (href) router.push(href);
        return;
      }
      if (
        e.data?.type !== "cahier-corpus-link" ||
        typeof e.data.path !== "string"
      )
        return;
      const ref = resolveCorpusLink("", e.data.path);
      if (!ref || ref.path !== e.data.path) return;
      router.push(
        (member
          ? corpusUrl(path, snap) + `&member=${encodeURIComponent(ref.path)}`
          : corpusUrl(ref.path, snap)) +
          `&fragment=${encodeURIComponent(typeof e.data.fragment === "string" ? e.data.fragment : "")}`,
      );
    };
    addEventListener("message", receive);
    return () => removeEventListener("message", receive);
  }, [snap, path, member, router]);
  const folder = path.includes("/")
    ? path.slice(0, path.lastIndexOf("/") + 1)
    : "";
  return (
    <>
      <AppLink className="back" href={corpusUrl(member ? path : folder, snap)}>
        ← {member ? `Archive : ${path.split("/").at(-1)}` : folder || "Corpus"}
      </AppLink>
      <h1 className="corpus-title">{(member || path).split("/").at(-1)}</h1>
      {error ? (
        <div className="notice error" role="alert">
          {error}
          <p>
            Le lien d’origine est conservé.{" "}
            <AppLink href={corpusUrl(folder, snap)}>
              Chercher dans ce dossier
            </AppLink>
            .
          </p>
          <MissingCorpusFile path={path} snapshot={snap} />
        </div>
      ) : !data ? (
        <p role="status">Chargement du fichier…</p>
      ) : (
        <>
          <p className="muted corpus-path">
            {path} · version {data.version} ·{" "}
            {(data.bytes / 1024).toLocaleString("fr-FR", {
              maximumFractionDigits: 0,
            })}{" "}
            Ko
          </p>
          {member && (
            <p className="corpus-path">
              Pièce extraite de{" "}
              <AppLink href={corpusUrl(path, snap)}>{path}</AppLink>. Ce n’est
              pas un fichier source distinct.
            </p>
          )}
          <p>
            <AppLink
              className="button"
              href={url(path, snap, "download", member)}
            >
              Télécharger {member ? "cette pièce" : "l’original"}
            </AppLink>
          </p>
          {data.neighbors && (
            <nav className="piece-navigation" aria-label="Pièces du dossier">
              {data.neighbors.previous && (
                <AppLink
                  href={
                    member
                      ? corpusUrl(path, snap) +
                        `&member=${encodeURIComponent(data.neighbors.previous)}`
                      : corpusUrl(data.neighbors.previous, snap)
                  }
                >
                  ← Pièce précédente
                </AppLink>
              )}
              {data.neighbors.next && (
                <AppLink
                  href={
                    member
                      ? corpusUrl(path, snap) +
                        `&member=${encodeURIComponent(data.neighbors.next)}`
                      : corpusUrl(data.neighbors.next, snap)
                  }
                >
                  Pièce suivante →
                </AppLink>
              )}
            </nav>
          )}
          {data.history?.length > 1 && (
            <label>
              Historique{" "}
              <select
                value={data.version}
                onChange={(e) => {
                  const h = data.history.find(
                    (h) => String(h.version) === e.target.value,
                  )!;
                  router.push(corpusUrl(h.path, h.snapshot));
                }}
              >
                {data.history.map((h) => (
                  <option key={h.version} value={h.version}>
                    Version {h.version}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!member && <RelatedDocuments path={path} snapshot={snap} />}
          {data.mime === "text/html" ? (
            <iframe
              className="corpus-frame"
              title={`Atlas : ${path}`}
              ref={frame}
              sandbox="allow-scripts"
              src={
                url(path, snap, "html", member) +
                (fragment ? `#${encodeURIComponent(fragment)}` : "")
              }
            />
          ) : data.mime === "application/pdf" ? (
            <iframe
              className="corpus-frame"
              title={`PDF : ${path}`}
              src={url(path, snap, "view", member)}
            />
          ) : /^image\/(png|jpeg|webp)$/.test(data.mime) ? (
            <img
              className="corpus-image"
              src={url(path, snap, "view", member)}
              alt={path}
            />
          ) : data.mime === "application/zip" && !member ? (
            <CorpusZip path={path} snapshot={snap} />
          ) : previewKind(member || path) !== "binary" ? (
            <FilePreview
              path={path}
              snapshot={snap}
              member={member}
              highlight={highlight}
            />
          ) : data.mime.startsWith("text/") ||
            data.mime === "application/json" ? (
            <div className="corpus-reading">
              <CorpusText
                path={path}
                snapshot={snap}
                member={member}
                base={data.path}
                markdown={/\.md$|\.markdown$/i.test(member || path)}
                fragment={fragment}
                highlight={highlight}
                linkRoots={data.linkRoots}
              />
            </div>
          ) : (
            <section
              className="binary-preview"
              aria-label="Informations du format"
            >
              <h2>
                {data.mime === "application/zip"
                  ? "Archive imbriquée"
                  : "Fichier spécialisé"}
              </h2>
              <p>
                {data.mime === "application/zip"
                  ? "Téléchargez cette archive imbriquée pour explorer son contenu."
                  : binaryDescription(member || path)}
              </p>
              <p>
                L’original reste disponible via le bouton de téléchargement
                ci-dessus.
              </p>
            </section>
          )}
        </>
      )}
    </>
  );
}
function CorpusText({
  path,
  snapshot,
  markdown,
  fragment,
  member,
  base,
  highlight,
  linkRoots,
}: {
  path: string;
  snapshot: string;
  markdown: boolean;
  fragment: string;
  member: string;
  /** Stored path of the text, which its relative links start from. */
  base: string;
  highlight: string;
  linkRoots?: readonly string[];
}) {
  const { data, error } = useCorpus<{ body: string }>(
    url(path, snapshot, "text", member),
  );
  useEffect(() => {
    if (data && fragment) document.getElementById(fragment)?.scrollIntoView();
  }, [data, fragment]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Chargement du texte…</p>;
  if (!markdown)
    return (
      <pre className="corpus-code">
        <Highlight text={data.body} query={highlight} />
      </pre>
    );
  return (
    <ReadingOutline
      contentKey={data.body}
      sectionHref={(id) =>
        corpusUrl(path, snapshot) +
        (member ? `&member=${encodeURIComponent(member)}` : "") +
        `&fragment=${encodeURIComponent(id)}`
      }
    >
      <article className="paper markdown">
        <Markdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeSlug, [rehypeHighlight, { query: highlight }]]}
          skipHtml
          components={{
            table: MarkdownTable,
            a: ({ href, children }) => {
              const app = applicationHref(href || "");
              if (app) return <AppLink href={app}>{children}</AppLink>;
              const ref = resolveCorpusLink(base, href || "", linkRoots);
              return (
                <AppLink
                  href={
                    ref
                      ? (member
                          ? corpusUrl(path, snapshot) +
                            `&member=${encodeURIComponent(ref.path)}`
                          : corpusUrl(ref.path, snapshot)) +
                        `&fragment=${encodeURIComponent(ref.fragment)}`
                      : href
                  }
                  target={ref ? undefined : "_blank"}
                  rel="noopener noreferrer"
                  {...(ref?.fragment && composed(ref.path) === composed(base)
                    ? sectionLink(ref.fragment)
                    : {})}
                >
                  {children}
                </AppLink>
              );
            },
            img: ({ src, alt }) => {
              const ref = resolveCorpusLink(
                base,
                typeof src === "string" ? src : "",
                linkRoots,
              );
              return ref ? (
                <img
                  src={
                    member
                      ? url(path, snapshot, "view", ref.path)
                      : url(ref.path, snapshot, "view")
                  }
                  alt={alt || ref.path}
                />
              ) : (
                <span>{alt || "Image externe"} — voir l’original</span>
              );
            },
          }}
        >
          {data.body}
        </Markdown>
      </article>
    </ReadingOutline>
  );
}
function MissingCorpusFile({
  path,
  snapshot,
}: {
  path: string;
  snapshot: string;
}) {
  const [offset, setOffset] = useState(0);
  const { data, error } = useCorpus<{
    matches: { archivePath: string; member: string }[];
    unreadable: number;
    nextOffset: number | null;
  }>(
    `/api/corpus/locate?${new URLSearchParams({ path, snapshot, offset: String(offset) })}`,
  );
  return (
    <>
      {error ? (
        <p>Recherche dans les archives indisponible.</p>
      ) : !data ? (
        <p>
          Recherche d’une pièce correspondante dans les archives du dossier…
        </p>
      ) : data.matches.length ? (
        <>
          <p>Pièce présente dans une archive :</p>
          <ul>
            {data.matches.map((m) => (
              <li key={m.archivePath}>
                <AppLink
                  href={
                    corpusUrl(m.archivePath, snapshot) +
                    `&member=${encodeURIComponent(m.member)}`
                  }
                >
                  {m.archivePath} → {m.member}
                </AppLink>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          Aucune pièce correspondante trouvée dans les archives consultables de
          ce dossier.
        </p>
      )}
      {!!data?.unreadable && (
        <p>{data.unreadable} archive(s) n’ont pas pu être inspectées.</p>
      )}
      {data?.nextOffset != null && (
        <button onClick={() => setOffset(data.nextOffset!)}>
          Chercher dans les archives suivantes
        </button>
      )}
    </>
  );
}
function CorpusZip({ path, snapshot }: { path: string; snapshot: string }) {
  const { data, error } = useCorpus<{
    members: { path: string; bytes: number }[];
  }>(url(path, snapshot, "members"));
  return error ? (
    <p role="alert">
      {error} Le téléchargement de l’archive originale reste disponible.
    </p>
  ) : !data ? (
    <p>Lecture de la table de l’archive…</p>
  ) : (
    <ul className="corpus-list">
      {data.members.map((m) => (
        <li key={m.path}>
          <AppLink
            href={
              corpusUrl(path, snapshot) +
              `&member=${encodeURIComponent(m.path)}`
            }
          >
            {m.path}
          </AppLink>
          <small>{m.bytes} octets</small>
        </li>
      ))}
    </ul>
  );
}
