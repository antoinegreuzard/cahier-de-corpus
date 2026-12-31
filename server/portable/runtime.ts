import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { comparePaths } from "../../shared/collation.ts";
import { composed, corpusLinkRoots } from "../../shared/corpus.ts";
import {
  pagePaths,
  pageViews,
  type PageView,
  type Seeds,
} from "../../shared/page-data.ts";
import { fileFormat, folderOf, searchOptions } from "../../shared/search.ts";
import type {
  Access,
  CatalogDocument,
  Overview,
  Role,
} from "../../shared/types.ts";
import { MAX_FILE_SIZE } from "../archive.ts";
import { boundedBody } from "../corpus-reader.ts";
import { configuredCorpusFileLimit } from "../corpus-limits.ts";
import {
  CORPUS_MANIFEST_LIMIT,
  CorpusError,
  requireCorpus,
  sha,
} from "../corpus.ts";
import { readZip } from "../importer.ts";
import type { SqlDatabase } from "../portable-db/database.ts";
import { dueDate, nextPublication } from "../schedule.ts";
import { createPortableAuth, type PortableIdentity } from "./auth.ts";
import type { PortableBlobStore } from "./blobs.ts";
import {
  collectorPartBytes,
  portableCorpus,
  type PortableSource,
} from "./corpus.ts";
import { createPortableNotes } from "./notes.ts";
import { portableReading } from "./reading.ts";
import { initializePortableSchema, setSetting, setting } from "./schema.ts";
import { portableStreams, StreamLimitError } from "./streams.ts";

const sourceItem = z.object({
  id: z.string().min(1).max(2048),
  path: z.string().min(1).max(2000),
  revision: z.string().max(2048).nullable(),
  modifiedAt: z.iso.datetime({ offset: true }).nullable(),
  mime: z.string().max(200).nullable(),
  bytes: z
    .number()
    .int()
    .min(0)
    .max(256 * 1024 * 1024)
    .nullable(),
});
const startCollector = z.object({
  files: z.array(sourceItem).min(1).max(20000),
});
const finishCollector = startCollector.extend({
  runId: z.string().regex(/^[a-f0-9]{32}$/),
});
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};
const uploadLimits = {
  fileBytes: 2 * 1024 * 1024,
  archiveBytes: 3 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
};
// Restoring one exported original also needs room for base64 and metadata.
const noteImportJsonLimit = 4 * Math.ceil(MAX_FILE_SIZE / 3) + 64 * 1024;
// Matches a browser's parallel connections. Pages with more images wait.
const downloadsPerSession = 6;
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: privateHeaders });

function safeResponse(response: Response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(privateHeaders))
    headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

async function requestBody(request: Request, limit: number, gzip = false) {
  const encoding = request.headers.get("content-encoding");
  const stream = request.body;
  requireCorpus(
    stream && (!encoding || (gzip && encoding === "gzip")),
    "INVALID_REQUEST_BODY",
  );
  return boundedBody(
    encoding ? stream.pipeThrough(new DecompressionStream("gzip")) : stream,
    limit,
  );
}

async function requestJson(
  request: Request,
  limit = 3 * 1024 * 1024,
  gzip = false,
) {
  return JSON.parse(
    (await requestBody(request, limit, gzip)).toString("utf8"),
  ) as unknown;
}

function sameSecret(a: string, b: string) {
  return timingSafeEqual(
    Buffer.from(sha(a), "hex"),
    Buffer.from(sha(b), "hex"),
  );
}

export type PortableRuntimeOptions = {
  db: SqlDatabase;
  blobs: PortableBlobStore;
  source: PortableSource;
  adminToken: string;
  readerToken: string;
  previousNamespace?: string;
  previousImportOrigin?: string;
  linkRoots?: string;
  publicOrigin: string;
  publicDemo?: boolean;
  ingestToken?: string;
  storageLimit?: string;
  wakeJob?: () => Promise<void>;
  clock?: () => Date;
};

export type PortableRuntimeInitialization = (
  run: () => Promise<void>,
) => Promise<void>;

export function cachePortableInitialization(): PortableRuntimeInitialization {
  let ready: Promise<void> | undefined;
  return (run) =>
    (ready ??= run().catch((error: unknown) => {
      ready = undefined;
      throw error;
    }));
}

export async function createPortableRuntime(
  options: PortableRuntimeOptions,
  initialize: PortableRuntimeInitialization = (run) => run(),
) {
  const {
    db,
    blobs,
    source,
    publicOrigin,
    publicDemo = false,
    adminToken,
    readerToken,
    previousNamespace,
    previousImportOrigin,
    linkRoots: rootConfig,
    ingestToken,
    storageLimit,
    wakeJob,
    clock = () => new Date(),
  } = options;
  const external = !("inventory" in source);
  if (
    external &&
    (!ingestToken ||
      ingestToken.length < 32 ||
      [adminToken, readerToken].includes(ingestToken))
  )
    throw new Error("CAHIER_INGEST_TOKEN_REQUIRED");
  const corpus = portableCorpus(db, blobs, source, {
    fileLimit: configuredCorpusFileLimit(storageLimit),
    clock,
  });
  const notes = createPortableNotes(db, blobs, previousImportOrigin);
  await initialize(async () => {
    await initializePortableSchema(db);
    await corpus.initialize();
    await notes.initialize();
    await notes.repair.initialize();
  });
  const linkRoots = corpusLinkRoots(rootConfig);
  const reading = portableReading(db, corpus, linkRoots);
  const streams = portableStreams(db, clock);
  const auth = createPortableAuth(db, {
    adminToken,
    readerToken,
    publicOrigin,
    previousNamespace,
    clock,
  });

  const scope = (role: Role | null): Access => ({
    private: !publicDemo,
    allowed: Boolean(role),
    role,
    ...(publicDemo ? { demo: true as const } : {}),
    providers: [],
    uploadLimits,
  });
  async function activeRun() {
    const id = await setting(db, "active");
    return id ? await corpus.run(id) : undefined;
  }
  async function status() {
    const active = await activeRun();
    return {
      source: source.kind,
      job: active
        ? {
            state:
              active.stage === "queued"
                ? "queued"
                : ["staging", "sealing"].includes(active.stage)
                  ? "running"
                  : active.stage === "failed"
                    ? "failed"
                    : "complete",
            at: active.created_at,
            ...(active.error_code ? { error: active.error_code } : {}),
          }
        : null,
    };
  }
  async function adminStatus() {
    const [pending, documents] = await Promise.all([
      notes.pendingCount(),
      notes.list({ pending: true }),
    ]);
    const id = await setting(db, "head");
    const run = id ? await corpus.run(id) : undefined;
    return {
      pending,
      documents,
      corpusAvailable: true,
      corpusSyncAvailable: !external,
      corpusStorage: await corpus.storage.status(clock()),
      corpusPending:
        run?.stage === "ready"
          ? {
              runId: run.id,
              files: (await corpus.rows(run.id)).length,
              releaseAt: run.release_at,
            }
          : null,
      librarySyncError: null,
    };
  }
  async function publications(keep = "") {
    return [
      ...(await reading.publications(keep)),
      ...(await notes.publications()).filter(
        (publication) => !keep || publication.id === keep,
      ),
    ].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async function overview(): Promise<Overview> {
    const [active, files, summary, documents] = await Promise.all([
      activeRun(),
      reading.home(),
      publications(),
      notes.list(),
    ]);
    return {
      documents: files.length + documents.length,
      corpusFiles: files.length,
      revisions:
        files.reduce((number, file) => number + file.version, 0) +
        documents.reduce((number, file) => number + file.version, 0),
      publications: summary.length,
      latest: summary[0] || null,
      nextPublication: nextPublication(clock()),
      timezone: "Europe/Paris",
      hour: "20:00",
      uploadLimits,
      lastCheck: null,
      libraryConnected: true,
      libraryLastSync: active?.published_at || null,
      librarySyncFailed: active?.stage === "failed",
      librarySync: {
        method:
          source.kind === "directory"
            ? "folder"
            : external
              ? "collector"
              : "source",
        lastCompletedAt: active?.published_at || null,
        active: null,
        lastAttempt: null,
      },
      coverage: files.length ? "Corpus importé" : "Import du corpus en attente",
    };
  }
  async function homeDocuments(selection?: unknown) {
    const all: CatalogDocument[] = [
      ...(await reading.home()),
      ...(await notes.list()).map((note) => ({
        ...note,
        href: `/documents/${note.id}`,
        path: note.source_key,
      })),
    ];
    const saved = JSON.parse((await setting(db, "home")) || "[]") as {
      id: string;
      title: string;
      path: string;
    }[];
    let selected = saved;
    if (selection !== undefined) {
      requireCorpus(
        Array.isArray(selection) &&
          selection.length <= 3 &&
          new Set(selection).size === selection.length,
        "INVALID_HOME_DOCUMENTS",
      );
      selected = selection.map((id) => {
        const document =
          all.find((candidate) => candidate.id === id) ||
          saved.find((candidate) => candidate.id === id);
        requireCorpus(document, "DOCUMENT_NOT_FOUND");
        return { id: document.id, title: document.title, path: document.path };
      });
      await setSetting(db, "home", JSON.stringify(selected));
    }
    return {
      selection: selected.map((item) => ({
        ...item,
        available: all.some(({ id }) => id === item.id),
      })),
      documents: selected.length
        ? selected.flatMap(({ id }) => all.find((item) => item.id === id) || [])
        : all.slice(0, 3),
    };
  }
  async function exportNotes({ principal }: PortableIdentity) {
    let archive: Response | undefined;
    const body = await streams.limit(
      {
        bucket: `export:${principal}`,
        slots: 1,
        paced: true,
        message:
          "Un export est déjà en cours avec cet accès. Réessayez après sa fin.",
        retryAfter: 60,
      },
      async () => {
        archive = await notes.export();
        return archive.body;
      },
    );
    return new Response(body, archive);
  }
  // Administration and the public demonstration, which has no session, are exempt.
  function file(
    request: Request,
    query: URLSearchParams,
    { role, session }: PortableIdentity,
  ) {
    if (role === "admin" || !session) return reading.file(request, query);
    return reading.file(request, query, (open) =>
      streams.limit(
        {
          bucket: `file:${session}`,
          slots: downloadsPerSession,
          wait: true,
          message:
            "Trop de téléchargements sont déjà en cours. Réessayez dans un instant.",
          retryAfter: 15,
          signal: request.signal,
        },
        open,
      ),
    );
  }
  async function get(request: Request, url: URL, identity: PortableIdentity) {
    const { pathname, searchParams } = url;
    switch (pathname) {
      case "/api/overview":
        return overview();
      case "/api/home-documents":
        return { documents: (await homeDocuments()).documents };
      case "/api/admin/home-documents":
        return homeDocuments();
      case "/api/admin/readers":
        return auth.readers();
      case "/api/admin/status":
        return adminStatus();
      case "/api/admin/corpus-sync":
        return external
          ? json({ error: "CORPUS_COLLECTOR_REQUIRED" }, 404)
          : status();
      case "/api/admin/corpus-r2":
        return { phase: "disabled" };
      case "/api/corpus":
        return reading.catalog(searchParams);
      case "/api/corpus/file":
        return file(request, searchParams, identity);
      case "/api/corpus/locate":
        return reading.locate(searchParams);
      case "/api/corpus/relations":
        return reading.relations(searchParams);
      case "/api/search-index":
        return reading.indexStatus();
      case "/api/admin/session":
        return { authenticated: identity.role === "admin" };
      case "/api/publication-catalog": {
        const items = await publications(searchParams.get("publication") || "");
        const offset = Number(searchParams.get("offset") || 0);
        requireCorpus(
          Number.isInteger(offset) && offset >= 0,
          "INVALID_PAGINATION",
        );
        return { items: items.slice(offset, offset + 20), total: items.length };
      }
      case "/api/documents":
        return notes.list({
          q: searchParams.get("q") || "",
          category: searchParams.get("category") || "",
        });
      case "/api/publications":
        return notes.publications();
      case "/api/document-catalog": {
        const { folder, format, scope } = searchOptions(searchParams);
        const [publishedNotes, notePaths] = await Promise.all([
          notes.list({
            q: searchParams.get("q") || "",
            category: searchParams.get("category") || "",
            folder,
            format,
            searchPaths: scope === "metadata",
          }),
          notes.publishedPaths(),
        ]);
        const noteResults = publishedNotes.map((note) => ({
          ...note,
          href: `/documents/${note.id}`,
          path: note.source_key,
        }));
        const catalog = await reading.documentCatalog(
          searchParams,
          noteResults,
        );
        return {
          ...catalog,
          folders: [
            ...new Set([
              ...catalog.folders,
              ...notePaths
                .map((path) => folderOf(composed(path)))
                .filter(Boolean),
            ]),
          ].sort(comparePaths),
          formats: [
            ...new Set([...catalog.formats, ...notePaths.map(fileFormat)]),
          ].sort(),
        };
      }
      case "/api/export":
        return exportNotes(identity);
    }
    if (pathname.startsWith("/api/publication-catalog/")) {
      const id = pathname.slice("/api/publication-catalog/".length);
      const offset = Number(searchParams.get("offset") || 0);
      requireCorpus(
        Number.isInteger(offset) && offset >= 0,
        "INVALID_PAGINATION",
      );
      return (await corpus.run(id))
        ? reading.publicationDetails(id, offset)
        : notes.publicationDetails(id, offset);
    }
    const document =
      /^\/api\/documents\/([a-f0-9]{24})(?:\/download\/(\d+))?$/.exec(pathname);
    if (document) {
      if (document[2]) {
        const original = await notes.download(document[1], Number(document[2]));
        requireCorpus(original, "DOCUMENT_NOT_FOUND");
        return new Response(original.body, {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(original.bytes),
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(original.name)}`,
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      }
      const version = searchParams.has("version")
        ? Number(searchParams.get("version"))
        : null;
      requireCorpus(
        version === null || (Number.isSafeInteger(version) && version > 0),
        "INVALID_DOCUMENT_VERSION",
      );
      const detail = await notes.document(
        document[1],
        version,
        searchParams.get("metadata") === "1",
      );
      requireCorpus(detail, "DOCUMENT_NOT_FOUND");
      return {
        ...detail,
        ...(linkRoots.length ? { linkRoots } : {}),
      };
    }
    return json({ error: "Route introuvable." }, 404);
  }
  async function page(
    request: Request,
    url: URL,
    identity: PortableIdentity | null,
  ) {
    const role = identity?.role ?? null;
    const { searchParams } = url;
    const view = searchParams.get("view");
    const raw = searchParams.get("query") || "";
    const id = searchParams.get("id") || "";
    requireCorpus(
      pageViews.some((valid) => valid === view) &&
        raw.length <= 12000 &&
        id.length <= 200,
      "INVALID_PAGE",
    );
    const seeds: Seeds = {};
    if (identity && !(publicDemo && view === "administration"))
      for (const path of pagePaths(
        view as PageView,
        new URLSearchParams(raw),
        id,
        role === "admin",
      )) {
        try {
          const data = await get(
            request,
            new URL(path, publicOrigin),
            identity,
          );
          seeds[path] =
            data instanceof Response
              ? {
                  loading: false,
                  data: null,
                  error: "Cette donnée est indisponible.",
                }
              : { loading: false, data, error: "" };
        } catch {
          seeds[path] = {
            loading: false,
            data: null,
            error: "Cette donnée est indisponible.",
          };
        }
      }
    return json({ access: scope(role), seeds });
  }
  async function wake() {
    if (wakeJob) await wakeJob().catch(() => undefined);
  }
  async function collector(request: Request, url: URL) {
    const token = request.headers.get("authorization") || "";
    if (
      !ingestToken ||
      !/^[\x20-\x7e]+$/.test(token) ||
      !sameSecret(`Bearer ${ingestToken}`, token)
    )
      return json({ error: "Accès au collecteur requis." }, 401);
    if (
      url.pathname === "/api/corpus-ingest/begin" &&
      request.method === "POST"
    ) {
      const { files } = startCollector.parse(
        await requestJson(request, CORPUS_MANIFEST_LIMIT, true),
      );
      const state = await corpus.collectorBegin(files, clock());
      if (!state.ready) await wake();
      return json(state);
    }
    if (
      url.pathname === "/api/corpus-ingest/part" &&
      request.method === "PUT"
    ) {
      const { searchParams } = url;
      const data = await requestBody(request, collectorPartBytes);
      return json(
        await corpus.collectorPart(
          searchParams.get("run") || "",
          searchParams.get("file") || "",
          Number(searchParams.get("part")),
          searchParams.get("sha256") || "",
          data,
        ),
      );
    }
    if (
      url.pathname === "/api/corpus-ingest/finish" &&
      request.method === "POST"
    ) {
      const { runId, files } = finishCollector.parse(
        await requestJson(request, CORPUS_MANIFEST_LIMIT, true),
      );
      const result = await corpus.collectorFinish(runId, files);
      await wake();
      return json(result, 202);
    }
    return json({ error: "Route introuvable." }, 404);
  }
  async function mutate(request: Request, url: URL) {
    const { pathname } = url;
    if (pathname === "/api/admin/corpus-sync" && request.method === "POST") {
      if (external) return json({ error: "CORPUS_COLLECTOR_REQUIRED" }, 404);
      await corpus.queue(clock());
      await wake();
      return json(await status(), 202);
    }
    if (pathname === "/api/admin/readers" && request.method === "POST")
      return json(await auth.grant(await requestJson(request, 4096)), 201);
    if (
      pathname.startsWith("/api/admin/readers/") &&
      request.method === "DELETE"
    ) {
      await auth.revoke(pathname.split("/").at(-1)!);
      return json({ revoked: true });
    }
    if (pathname === "/api/admin/home-documents" && request.method === "POST") {
      const { ids } = z
        .object({ ids: z.array(z.string().max(200)).max(3) })
        .parse(await requestJson(request, 4096));
      return json(await homeDocuments(ids));
    }
    if (pathname === "/api/admin/publish" && request.method === "POST") {
      const body = z
        .object({
          corpusRunId: z
            .string()
            .regex(/^[a-f0-9]{32}$/)
            .optional(),
        })
        .parse(await requestJson(request, 4096));
      return json(
        body.corpusRunId
          ? {
              corpusPublication: await corpus.publish(
                clock(),
                body.corpusRunId,
              ),
            }
          : { publication: await notes.publish(clock()) },
      );
    }
    if (pathname === "/api/admin/import" && request.method === "POST") {
      const body = z
        .object({
          documents: z.array(z.unknown()),
          historical: z.boolean().optional(),
        })
        .parse(await requestJson(request, noteImportJsonLimit, true));
      return json(await notes.import(body.documents, clock(), body.historical));
    }
    if (pathname === "/api/admin/import-zip" && request.method === "POST") {
      requireCorpus(
        request.headers.get("content-type") === "application/zip",
        "INVALID_ARCHIVE",
      );
      const records = await readZip(
        await requestBody(request, uploadLimits.archiveBytes),
        uploadLimits,
      );
      return json(await notes.import(records, clock()));
    }
    if (pathname === "/api/admin/search-index" && request.method === "POST")
      return json(await reading.indexStatus());
    return json({ error: "Route introuvable." }, 404);
  }
  async function fetchRequest(request: Request): Promise<Response> {
    if (request.method === "HEAD") {
      const response = await fetchRequest(
        new Request(request.url, { headers: request.headers }),
      );
      await response.body?.cancel().catch(() => undefined);
      return new Response(null, {
        status: response.status,
        headers: response.headers,
      });
    }
    const url = new URL(request.url);
    try {
      if (url.pathname === "/feed.xml")
        return new Response(null, { status: 410, headers: privateHeaders });
      if (url.pathname === "/api/health" && request.method === "GET") {
        await setting(db, "schemaVersion");
        return json({ ok: true });
      }
      if (
        publicDemo &&
        (request.method !== "GET" ||
          url.pathname === "/api/session" ||
          url.pathname === "/api/export" ||
          url.pathname.startsWith("/api/admin/") ||
          url.pathname.startsWith("/api/corpus-ingest/"))
      )
        return json({ error: "La démonstration est en lecture seule." }, 401);
      if (url.pathname.startsWith("/api/corpus-ingest/"))
        return await collector(request, url);
      if (["/api/admin/session", "/api/session"].includes(url.pathname)) {
        if (request.method === "POST")
          return safeResponse(
            await auth.login(request, url.pathname === "/api/admin/session"),
          );
        if (request.method === "DELETE")
          return safeResponse(await auth.logout(request));
      }
      const identity: PortableIdentity | null = publicDemo
        ? { role: "reader", principal: "demo", session: null }
        : await auth.identity(request);
      const role = identity?.role ?? null;
      if (url.pathname === "/api/access" && request.method === "GET")
        return json(scope(role));
      if (url.pathname === "/api/page-data" && request.method === "GET")
        return await page(request, url, identity);
      if (url.pathname === "/api/admin/session" && request.method === "GET")
        return json({ authenticated: role === "admin" });
      if (
        !identity ||
        (url.pathname.startsWith("/api/admin/") && role !== "admin")
      )
        return json({ error: "Accès privé : authentification requise." }, 401);
      if (request.method !== "GET") {
        if (!auth.mutationAllowed(request))
          return json({ error: "Origine refusée." }, 403);
        return await mutate(request, url);
      }
      const result = await get(request, url, identity);
      return result instanceof Response ? safeResponse(result) : json(result);
    } catch (error) {
      if (error instanceof StreamLimitError)
        return Response.json(
          { error: error.message },
          {
            status: 429,
            headers: {
              ...privateHeaders,
              "Retry-After": String(error.retryAfter),
            },
          },
        );
      if (
        error instanceof CorpusError ||
        error instanceof z.ZodError ||
        error instanceof SyntaxError
      ) {
        const code =
          error instanceof CorpusError ? error.message : "INVALID_REQUEST_BODY";
        if (code === "CORPUS_RETENTION_RETRY_REQUIRED") {
          await wake();
          return Response.json(
            { error: code },
            {
              status: 409,
              headers: { ...privateHeaders, "Retry-After": "2" },
            },
          );
        }
        const status = code.endsWith("_NOT_FOUND")
          ? 404
          : code === "PREVIEW_TOO_LARGE_DOWNLOAD_ORIGINAL"
            ? 413
            : code === "CORPUS_STORAGE_BUDGET_REACHED"
              ? 507
              : code.startsWith("CORPUS_TRANSFER_")
                ? 409
                : 400;
        return json({ error: code }, status);
      }
      console.error(
        `CAHIER_PORTABLE_REQUEST_FAILED ${request.method} ${url.pathname.startsWith("/api/corpus-ingest/") ? "ingest" : "api"}`,
      );
      return json({ error: "Service momentanément indisponible." }, 503);
    }
  }
  let lastNoteCheck = "";
  return {
    fetch: fetchRequest,
    async pendingAt() {
      const active = await activeRun();
      const now = clock();
      const [maintenance = null] = [
        await corpus.pendingAt(now),
        await notes.repair.pendingAt(now),
      ]
        .filter((value) => value !== null)
        .sort();
      const intake =
        active?.stage === "ready"
          ? active.release_at
          : active &&
              (active.stage === "sealing" ||
                (!external && ["queued", "staging"].includes(active.stage)))
            ? active.claim_until || now.toISOString()
            : null;
      if (!intake || (maintenance && maintenance < intake)) return maintenance;
      return intake;
    },
    async tick(now = clock()) {
      const releaseDate = dueDate(now);
      if (lastNoteCheck < releaseDate) {
        await notes.publish(now, "daily");
        lastNoteCheck = releaseDate;
      }
      return (await corpus.tick(now)) || notes.repair.step(now);
    },
  };
}
