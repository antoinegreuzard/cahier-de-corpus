import { comparePaths } from "../shared/collation.ts";
import { applicationHref } from "../shared/navigation.ts";
import type { Express, Request, Response } from "express";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { blobKey } from "./corpus-blobs.ts";
import { CorpusError, requireCorpus, sha } from "./corpus.ts";
import { composed, corpusUrl, resolveCorpusLink } from "../shared/corpus.ts";
import {
  archiveMember,
  inspectCorpusZip,
  openCorpusZip,
} from "./corpus-zip.ts";
import { searchOptions, folderOf, fileFormat } from "../shared/search.ts";
import {
  DOCX_PREVIEW_BYTES,
  TEXT_PREVIEW_BYTES,
  previewKind,
} from "../shared/file-preview.ts";
import { docxPreview, textPreview } from "./file-preview.ts";
import type { SendBody } from "./guarded-stream.ts";
import { boundedHtml } from "./html-limits.ts";
import { decodeText } from "./text-encoding.ts";

const CORPUS_STREAM_IDLE_MS = 15_000;
const CORPUS_STREAM_MAX_MS = 120_000;
// Slowest sustained rate accepted, so large originals outlive the base limit.
const CORPUS_STREAM_MIN_BYTES_PER_MS = 64;
// Matches a browser's parallel connections. Pages with more images wait.
const CORPUS_STREAMS_PER_READER = 6;
const CORPUS_STREAMS_WAITING = 200;

// SQLite originals stay retention-pinned until this source reader is canceled.
// Enforce bounds here instead of relying on proxy connection behavior.
export async function pipeCorpusBody(
  body: ReadableStream<Uint8Array>,
  bytes: number,
  res: Writable,
  disconnected: AbortSignal,
) {
  const reader = body.getReader();
  const timeout = new AbortController();
  const signal = AbortSignal.any([disconnected, timeout.signal]);
  const maximum = setTimeout(
    () => timeout.abort(),
    CORPUS_STREAM_MAX_MS + bytes / CORPUS_STREAM_MIN_BYTES_PER_MS,
  );
  let idle: ReturnType<typeof setTimeout> | undefined;
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= reader.cancel().catch(() => {});
    return cancellation;
  };
  const resetIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => timeout.abort(), CORPUS_STREAM_IDLE_MS);
  };
  const abort = () => void cancel();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  else resetIdle();
  try {
    await pipeline(
      Readable.from(
        (async function* () {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              if (idle) clearTimeout(idle);
              idle = undefined;
              break;
            }
            resetIdle();
            yield value;
          }
        })(),
      ),
      res,
      { signal },
    );
  } finally {
    clearTimeout(maximum);
    if (idle) clearTimeout(idle);
    signal.removeEventListener("abort", abort);
    await cancel();
  }
}

export function corpusMime(path: string) {
  const ext = fileFormat(path);
  return (
    (
      {
        html: "text/html",
        htm: "text/html",
        md: "text/markdown",
        markdown: "text/markdown",
        txt: "text/plain",
        json: "application/json",
        jsonl: "text/plain",
        csv: "text/csv",
        py: "text/plain",
        sh: "text/plain",
        cpp: "text/plain",
        hpp: "text/plain",
        lex: "text/plain",
        sha256: "text/plain",
        js: "text/javascript",
        cjs: "text/javascript",
        css: "text/css",
        svg: "image/svg+xml",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        webp: "image/webp",
        pdf: "application/pdf",
        zip: "application/zip",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      } as Record<string, string>
    )[ext] || "application/octet-stream"
  );
}
export async function boundedBody(
  stream: ReadableStream<Uint8Array>,
  limit: number,
) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      requireCorpus(size <= limit, "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}
type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
const isElement = (n: Node): n is Element => "tagName" in n;
export const htmlHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy":
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
};
type Resource = { bytes: Buffer; mime: string };
const EMBEDDED_PREVIEW_BYTES = 32 * 1024 * 1024;
export const ARCHIVE_RESOURCE_BYTES = 24 * 1024 * 1024;
// Members extracted for one page; missing references need no read.
const ARCHIVE_RESOURCE_LIMIT = 2_000;
// Paths looked up in the corpus for one page, present or missing.
const CORPUS_LOOKUP_LIMIT = 100_000;
// Browsers flatten elements far below this depth.
const PREVIEW_DEPTH_LIMIT = 5_000;
export async function renderCorpusHtml(
  html: string,
  path: string,
  snapshot: string,
  access: {
    corpus: Pick<CorpusAccess["corpus"], "find"> &
      Partial<Pick<CorpusAccess["corpus"], "linkRoots">>;
    blobs: CorpusAccess["blobs"];
  },
  archiveResource?: (
    path: string,
    remainingBytes: number,
  ) => Promise<Resource | null>,
) {
  const doc = parse(
    html,
    // A small file cannot use all the memory that a large one may need.
    boundedHtml(
      Math.min(1_500_000, 524_288 + html.length),
      () => new CorpusError("PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL"),
    ),
  );
  const roots = access.corpus.linkRoots?.();
  let embedded = Buffer.byteLength(html);
  const archiveResources = new Map<string, Promise<Resource | null>>();
  let extracted = 0;
  const files = new Map<string, ReturnType<typeof access.corpus.find>>();
  const contents = new Map<string, Resource | null>();
  const find = (target: string) => {
    let file = files.get(target);
    if (file === undefined) {
      requireCorpus(
        files.size < CORPUS_LOOKUP_LIMIT,
        "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
      );
      file = access.corpus.find(target, snapshot);
      files.set(target, file);
    }
    return file;
  };
  const load = async (href: string, base = path): Promise<Resource | null> => {
    const ref = resolveCorpusLink(base, href, roots);
    if (!ref) return null;
    if (archiveResource) {
      let pending = archiveResources.get(ref.path);
      if (!pending) {
        pending = archiveResource(ref.path, EMBEDDED_PREVIEW_BYTES - embedded);
        archiveResources.set(ref.path, pending);
        if (await pending) extracted++;
        requireCorpus(
          extracted <= ARCHIVE_RESOURCE_LIMIT,
          "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
        );
      }
      const resource = await pending;
      embedded += resource?.bytes.length || 0;
      requireCorpus(
        embedded <= EMBEDDED_PREVIEW_BYTES,
        "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
      );
      return resource;
    }
    const f = find(ref.path);
    if (!f || f.bytes > 20 * 1024 * 1024) return null;
    embedded += f.bytes;
    requireCorpus(
      embedded <= EMBEDDED_PREVIEW_BYTES,
      "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
    );
    let resource = contents.get(ref.path);
    if (resource === undefined) {
      const obj = await access.blobs.get(
        blobKey(f.sha256),
        undefined,
        snapshot,
      );
      resource = obj && {
        bytes: await boundedBody(obj.body, f.bytes),
        mime: corpusMime(f.path),
      };
      contents.set(ref.path, resource);
    }
    return resource;
  };
  async function cssResources(css: string, base: string) {
    // Also match an unclosed url(, up to the next one: the search then resumes
    // there instead of reading the same characters again from each of them.
    const pattern =
      /url\(\s*(?:"([^"]*)"\s*\)|'([^']*)'\s*\)|((?:(?!url\()[^\s)])*)\s*(\)?))/gi;
    let result = "",
      last = 0;
    for (const match of css.matchAll(pattern)) {
      if (match[4] === "") continue;
      const href = match[1] ?? match[2] ?? match[3];
      let replacement = match[0];
      if (!href.startsWith("data:") && !href.startsWith("#")) {
        const data = await load(href, base);
        replacement = data
          ? `url("data:${data.mime};base64,${data.bytes.toString("base64")}")`
          : 'url("")';
      }
      result += css.slice(last, match.index) + replacement;
      last = match.index + match[0].length;
    }
    return result + css.slice(last);
  }
  async function walk(node: Node, depth = 0): Promise<void> {
    if (!("childNodes" in node)) return;
    requireCorpus(
      depth < PREVIEW_DEPTH_LIMIT,
      "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL",
    );
    // Go on with an empty stack before the calls of a deep tree fill it.
    if (depth % 256 === 255) await null;
    const kept: typeof node.childNodes = [];
    for (const child of node.childNodes) {
      if (isElement(child)) {
        const attr = (name: string) =>
          child.attrs.find((a) => a.name === name)?.value;
        const set = (name: string, value: string) => {
          child.attrs = child.attrs.filter((a) => a.name !== name);
          child.attrs.push({ name, value });
        };
        if (
          child.tagName === "base" ||
          (child.tagName === "meta" && attr("http-equiv")) ||
          ["iframe", "object", "embed", "form"].includes(child.tagName)
        )
          continue;
        if (
          child.tagName === "a" &&
          (!attr("href")?.startsWith("#") ||
            applicationHref(attr("href") || ""))
        ) {
          const route = applicationHref(attr("href") || "");
          const ref = resolveCorpusLink(path, attr("href") || "", roots);
          child.attrs = child.attrs.filter(
            (a) => !["href", "target", "ping", "download"].includes(a.name),
          );
          if (route) {
            set("href", "#");
            set("data-cahier-route", route);
          } else if (ref) {
            set("href", "#");
            set("data-cahier-path", ref.path);
            set("data-cahier-fragment", ref.fragment);
          } else set("title", "Lien externe : consulter le fichier original");
        }
        if (
          child.tagName === "img" &&
          attr("src") &&
          !attr("src")!.startsWith("data:image/")
        ) {
          const data = await load(attr("src")!);
          set(
            "src",
            data && data.mime.startsWith("image/")
              ? `data:${data.mime};base64,${data.bytes.toString("base64")}`
              : "",
          );
          if (!data)
            set("alt", `${attr("alt") || "Image"} — fichier absent du corpus`);
        }
        if (child.tagName === "link" && attr("rel") === "stylesheet") {
          const href = attr("href") || "";
          const data = await load(href);
          child.tagName = "style";
          child.attrs = [];
          child.childNodes = [
            {
              nodeName: "#text",
              value: await cssResources(
                data ? decodeText(data.bytes).text : "",
                resolveCorpusLink(path, href, roots)?.path || path,
              ),
              parentNode: child,
            },
          ];
        } else if (child.tagName === "style") {
          for (const text of child.childNodes) {
            if (text.nodeName === "#text" && "value" in text)
              text.value = await cssResources(text.value, path);
          }
        }
        if (attr("style"))
          set("style", await cssResources(attr("style")!, path));
        if (child.tagName === "script" && attr("src")) {
          const data = await load(attr("src")!);
          child.attrs = child.attrs.filter((a) => a.name !== "src");
          child.childNodes = [
            {
              nodeName: "#text",
              value: data ? decodeText(data.bytes).text : "",
              parentNode: child,
            },
          ];
        }
      }
      await walk(child, depth + 1);
      kept.push(child);
    }
    node.childNodes = kept;
  }
  await walk(doc);
  // The frame has an opaque origin. Only in-corpus navigation is accepted by
  // the parent, which validates the sender against its actual iframe window.
  const bridge = `<script>addEventListener('click',e=>{const a=e.target.closest?.('a[data-cahier-path],a[data-cahier-route]');if(!a)return;e.preventDefault();if(a.dataset.cahierRoute){parent.postMessage({type:'cahier-app-link',href:a.dataset.cahierRoute},'*');return}parent.postMessage({type:'cahier-corpus-link',path:a.dataset.cahierPath,fragment:a.dataset.cahierFragment},'*')});</script>`;
  return serialize(doc) + bridge;
}
export function corpusCatalog(access: CorpusAccess, query: URLSearchParams) {
  const options = searchOptions(query);
  const content =
    options.scope === "content"
      ? access.reading?.search(
          (query.get("q") || "").slice(0, 300),
          query.get("snapshot") || undefined,
        )
      : undefined;
  return {
    ...access.corpus.catalog(
      query.get("snapshot") || undefined,
      query.get("prefix") || "",
      (query.get("q") || "").slice(0, 300),
      Math.max(0, Number(query.get("offset")) || 0),
      options,
      options.scope === "content"
        ? new Map(content?.hits.map((h) => [h.path, h.snippet]))
        : undefined,
    ),
    ...(content ? { index: content.status, capped: content.capped } : {}),
  };
}
export async function corpusInfo(access: CorpusAccess, query: URLSearchParams) {
  const { corpus } = access;
  const roots = corpus.linkRoots();
  const readerConfig = roots.length ? { linkRoots: roots } : {};
  const snapshot = corpus.snapshot(query.get("snapshot") || undefined);
  const member = query.get("member") || "";
  const file = corpus.find(query.get("path") || "", snapshot || undefined);
  if (!file) throw new Error("Fichier absent de cette publication du corpus.");
  const { path } = file;
  const mime = corpusMime(path);
  if (member) {
    requireCorpus(mime === "application/zip", "NOT_ARCHIVE");
    const contents = await inspectCorpusZip(access, {
      ...file,
      snapshot: snapshot ?? undefined,
    });
    const info = archiveMember(contents.members, member);
    requireCorpus(info, "ARCHIVE_MEMBER_NOT_FOUND");
    return {
      ...file,
      ...readerConfig,
      path: info.path,
      snapshot,
      mime: corpusMime(info.path),
      bytes: info.bytes,
      archivePath: path,
      history: [],
      neighbors: neighbors(contents.members, info.path),
    };
  }
  return {
    ...file,
    ...readerConfig,
    snapshot,
    mime,
    history: corpus.history(file.libraryId),
    legacyId: sha(`library/${file.libraryId}`).slice(0, 24),
    neighbors: neighbors(corpus.index(snapshot || undefined).files, path),
  };
}
function neighbors(files: { path: string }[], path: string) {
  const folder = folderOf(composed(path));
  const siblings = files
    .filter((f) => folderOf(composed(f.path)) === folder)
    .sort((a, b) => comparePaths(a.path, b.path));
  const at = siblings.findIndex((f) => f.path === path);
  return {
    previous: siblings[at - 1]?.path || null,
    next: siblings[at + 1]?.path || null,
  };
}
export function mountCorpus(
  app: Express,
  access: CorpusAccess,
  streamPrincipal: (request: Request) => string | undefined = () => undefined,
  sendBody?: SendBody,
) {
  const { corpus, blobs } = access;
  const streams = new Map<
    string,
    { active: number; waiting: (() => void)[] }
  >();
  // Resolves to a release function once a slot is free, or null when refused.
  const reserveStream = async (request: Request, res: Response) => {
    const principal = streamPrincipal(request);
    if (!principal) return () => {};
    const queue = streams.get(principal) || { active: 0, waiting: [] };
    streams.set(principal, queue);
    if (queue.active < CORPUS_STREAMS_PER_READER) queue.active++;
    else {
      if (queue.waiting.length >= CORPUS_STREAMS_WAITING) return null;
      // A finishing stream hands its slot over, so `active` stays unchanged.
      const granted = await new Promise<boolean>((resolve) => {
        const settle = (value: boolean) => {
          clearTimeout(timer);
          res.off("close", leave);
          resolve(value);
        };
        const grant = () => settle(true);
        const leave = () => {
          queue.waiting.splice(queue.waiting.indexOf(grant), 1);
          settle(false);
        };
        const timer = setTimeout(leave, CORPUS_STREAM_MAX_MS);
        res.once("close", leave);
        queue.waiting.push(grant);
      });
      if (!granted) return null;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = queue.waiting.shift();
      if (next) next();
      else if (!--queue.active) streams.delete(principal);
    };
  };
  app.get("/api/corpus", (req, res) => {
    try {
      res.json(
        corpusCatalog(
          access,
          new URL(req.originalUrl, "http://local").searchParams,
        ),
      );
    } catch {
      res.status(404).json({ error: "Publication du corpus introuvable." });
    }
  });
  app.get("/api/corpus/relations", (req, res) => {
    try {
      res.json(
        access.reading?.relations(
          String(req.query.path || ""),
          String(req.query.snapshot || "") || undefined,
        ) || null,
      );
    } catch {
      res
        .status(404)
        .json({ error: "Relations indisponibles pour cette publication." });
    }
  });
  app.get("/api/corpus/file", async (req, res) => {
    try {
      const snapshot = corpus.snapshot(
        typeof req.query.snapshot === "string" ? req.query.snapshot : undefined,
      );
      const requested = String(req.query.path || "");
      const file = corpus.find(requested, snapshot || undefined);
      if (!file)
        return res.status(404).json({
          error: "Fichier absent de cette publication du corpus.",
          path: requested,
        });
      const { path } = file;
      const mode = String(req.query.mode || "info");
      const mime = corpusMime(path);
      const archive = {
        bytes: file.bytes,
        sha256: file.sha256,
        snapshot: snapshot ?? undefined,
      };
      const member =
        typeof req.query.member === "string" ? req.query.member : undefined;
      if (mode === "info")
        return res.json(
          await corpusInfo(
            access,
            new URL(req.originalUrl, "http://local").searchParams,
          ),
        );
      if (mode === "preview") {
        const kind = previewKind(member || path);
        if (kind === "binary")
          return res
            .status(415)
            .json({ error: "Aperçu indisponible pour ce format." });
        const limit = kind === "docx" ? DOCX_PREVIEW_BYTES : TEXT_PREVIEW_BYTES;
        let content: Buffer;
        let truncated = false;
        if (member) {
          requireCorpus(mime === "application/zip", "NOT_ARCHIVE");
          try {
            const contents = await inspectCorpusZip(
              access,
              archive,
              member,
              limit,
            );
            requireCorpus(contents.content, "ARCHIVE_MEMBER_NOT_FOUND");
            content = contents.content;
          } catch {
            return res.json({
              kind: "unavailable",
              reason: `Cette pièce ne peut pas être prévisualisée (archive invalide ou pièce de plus de ${limit / 1024 / 1024} Mio). Revenez à l’archive pour télécharger l’original complet.`,
            });
          }
        } else {
          if (kind === "docx" && file.bytes > limit)
            return res.json({
              kind: "unavailable",
              reason:
                "Ce DOCX dépasse la limite d’aperçu de 8 Mio. Téléchargez l’original pour le consulter.",
            });
          truncated = file.bytes > limit;
          const object = await blobs.get(
            blobKey(file.sha256),
            { offset: 0, length: Math.min(file.bytes, limit) },
            snapshot ?? undefined,
          );
          requireCorpus(object, "ORIGINAL_UNAVAILABLE");
          content = await boundedBody(object.body, limit);
        }
        return res.json(
          kind === "docx"
            ? await docxPreview(content)
            : textPreview(content, truncated),
        );
      }
      if (mode === "html") {
        res.vary("Sec-Fetch-Dest").vary("Sec-Fetch-Site");
        // The parent reader's CSP prevents a script from navigating its frame
        // to an external origin. A top-level HTML document has no such parent.
        // Browser-controlled Fetch Metadata therefore gates executable previews;
        // direct links and clients without these headers open the safe reader.
        if (
          req.get("Sec-Fetch-Dest") !== "iframe" ||
          req.get("Sec-Fetch-Site") !== "same-origin"
        )
          return res.redirect(
            303,
            corpusUrl(path, snapshot || "") +
              (member ? `&member=${encodeURIComponent(member)}` : ""),
          );
      }
      if (member) {
        requireCorpus(mime === "application/zip", "NOT_ARCHIVE");
        const contents = await openCorpusZip(access, archive);
        try {
          const info = archiveMember(contents.members, member);
          requireCorpus(info, "ARCHIVE_MEMBER_NOT_FOUND");
          const memberMime = corpusMime(info.path);
          const content = await contents.read(info.path);
          requireCorpus(content, "ARCHIVE_MEMBER_NOT_FOUND");
          if (mode === "text")
            return res.json({ body: decodeText(content).text });
          if (mode === "html") {
            requireCorpus(memberMime === "text/html", "NOT_HTML");
            const html = await renderCorpusHtml(
              decodeText(content).text,
              info.path,
              snapshot!,
              access,
              async (resource, remainingBytes) => {
                const bytes = await contents.read(
                  resource,
                  Math.min(remainingBytes, ARCHIVE_RESOURCE_BYTES),
                );
                return bytes ? { bytes, mime: corpusMime(resource) } : null;
              },
            );
            res.set(htmlHeaders);
            return res.send(html);
          }
          const inline =
            mode === "view" &&
            /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(memberMime);
          res.set({
            "Content-Type": memberMime,
            "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(info.path.split("/").at(-1)!)}`,
            "Content-Security-Policy":
              "sandbox; default-src 'none'; frame-ancestors 'self'",
            "X-Frame-Options": "SAMEORIGIN",
          });
          return res.send(content);
        } finally {
          contents.close();
        }
      }
      if (mode === "members")
        return res.json(await inspectCorpusZip(access, archive));
      if (
        mode === "text" &&
        !mime.startsWith("text/") &&
        mime !== "application/json"
      )
        return res.status(415).json({ error: "Aperçu texte indisponible." });
      if (mode === "html") requireCorpus(mime === "text/html", "NOT_HTML");
      // Reserve before blobs.get(), which acquires the SQLite retention pin.
      const releaseStream =
        mode === "text" || mode === "html"
          ? undefined
          : await reserveStream(req, res);
      if (releaseStream === null) {
        if (res.destroyed) return;
        return res.set("Retry-After", "15").status(429).json({
          error:
            "Trop de téléchargements sont déjà en cours. Réessayez dans un instant.",
        });
      }
      let object: Awaited<ReturnType<typeof blobs.get>> = null;
      try {
        object = await blobs.get(
          blobKey(file.sha256),
          undefined,
          snapshot ?? undefined,
        );
        requireCorpus(object, "ORIGINAL_UNAVAILABLE");
        if (mode === "text") {
          return res.json({
            body: decodeText(await boundedBody(object.body, 24 * 1024 * 1024))
              .text,
          });
        }
        if (mode === "html") {
          const html = await renderCorpusHtml(
            decodeText(await boundedBody(object.body, 24 * 1024 * 1024)).text,
            path,
            snapshot!,
            access,
          );
          res.set(htmlHeaders);
          return res.send(html);
        }
        const inline =
          mode === "view" &&
          /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(mime);
        res.set({
          "Content-Type": mime,
          "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(path.split("/").at(-1)!)}`,
          "Content-Security-Policy":
            "sandbox; default-src 'none'; frame-ancestors 'self'",
          "X-Frame-Options": "SAMEORIGIN",
          "Content-Length": String(file.bytes),
        });
        if (sendBody) return await sendBody(res, object.body);
        const disconnected = new AbortController();
        const abort = () => disconnected.abort();
        req.once("aborted", abort);
        res.once("close", abort);
        if (req.aborted || res.destroyed) abort();
        try {
          await pipeCorpusBody(
            object.body,
            file.bytes,
            res,
            disconnected.signal,
          );
        } finally {
          req.off("aborted", abort);
          res.off("close", abort);
        }
      } finally {
        if (object && !object.body.locked)
          await object.body.cancel().catch(() => {});
        releaseStream?.();
      }
    } catch (error) {
      const pruned =
        error instanceof CorpusError &&
        error.message === "CORPUS_VERSION_PRUNED";
      if (!res.headersSent)
        res.status(pruned ? 410 : 422).json({
          ...(pruned ? { code: "CORPUS_VERSION_PRUNED" } : {}),
          error: pruned
            ? "Cette ancienne version a été supprimée pour libérer de l’espace. Une version plus récente reste conservée."
            : error instanceof CorpusError
              ? error.message
              : "Lecture du fichier impossible.",
        });
      else res.destroy();
    }
  });
  app.get("/api/corpus/locate", async (req, res) => {
    try {
      const snapshot = String(req.query.snapshot || "");
      const path = String(req.query.path || "");
      const dir = composed(folderOf(path));
      const name = path.slice(folderOf(path).length);
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const page = corpus.catalog(snapshot, dir, ".zip", offset);
      const candidates = page.files
        .slice(0, 5)
        .filter(
          (f) => f.path.endsWith(".zip") && folderOf(composed(f.path)) === dir,
        );
      const matches = [];
      let unreadable = 0;
      for (const archive of candidates) {
        try {
          const { members } = await inspectCorpusZip(access, {
            ...archive,
            snapshot: page.snapshot ?? undefined,
          });
          const member = archiveMember(members, name);
          if (member)
            matches.push({ archivePath: archive.path, member: member.path });
        } catch {
          unreadable++;
        }
      }
      res.json({
        matches,
        unreadable,
        nextOffset: offset + 5 < page.total ? offset + 5 : null,
      });
    } catch {
      res
        .status(404)
        .json({ error: "Recherche dans les archives indisponible." });
    }
  });
}
