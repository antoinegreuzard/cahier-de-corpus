import type { Request, Response } from "express";
import { mountAccountLogin, type AccountLogin } from "./account-login.ts";
import type { Store } from "./archive.ts";
import type { Access, Role, Session, SessionStore } from "../shared/types.ts";
import { errorMessage } from "../shared/errors.ts";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { corpusCatalog, corpusInfo, mountCorpus } from "./corpus-reader.ts";
import { requireCorpus } from "./corpus.ts";
import { transferFailure } from "./transfer-failure.ts";
import { documentCatalog } from "./document-catalog.ts";
import { homeDocuments } from "./home-documents.ts";
import { publicationCatalog } from "./publication-catalog.ts";
import { librarySyncStatus } from "./sync-status.ts";
import {
  pagePaths,
  pageViews,
  type PageView,
  type Seeds,
} from "../shared/page-data.ts";
import { searchOptions } from "../shared/search.ts";
import { previousInstallationNamespace } from "../shared/installation-names.ts";
import {
  SESSION_COOKIE_NAME,
  sessionCookieNames,
  sessionCookieValues,
} from "../shared/session-cookie.ts";
import { ReaderAccess } from "./reader-access.ts";
import type { CorpusSync } from "./source-sync.ts";
interface AppOptions {
  store: Store;
  token: string;
  viewerToken?: string;
  clock?: () => Date;
  libraryConfigured?: boolean;
  workSourceConfigured?: boolean;
  secureCookies?: boolean;
  previousNamespace?: string;
  privateMode?: boolean;
  sessionStore?: SessionStore;
  botId?: { required: boolean; secret?: string };
  zipLimits?: { archiveBytes: number; totalBytes: number };
  publicOrigin?: string;
  siteName?: string;
  accountLogin?: AccountLogin;
  oauthFetch?: typeof fetch;
  corpusAccess?: CorpusAccess;
  corpusSync?: CorpusSync;
  writeBudget?: { used: () => number; limit: number };
  clientAddress?: (request: Request) => string;
  /** For hosts whose Node responses do not wait for a slow client. */
  sendBody?: SendBody;
}
import express from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { archiveExport, textStream } from "./archive-export.ts";
import type { SendBody } from "./guarded-stream.ts";
import { loginLimit, requestLimit } from "./login-limit.ts";
import {
  BOTID_PROOF_HEADER,
  verifyBotIdProof,
  validBotIdSecret,
} from "../shared/botid-proof.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { nextPublication } from "./schedule.ts";
import { readZip } from "./importer.ts";

function equal(a = "", b = "") {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const tooManyRequests = (
  res: Response,
  error = "Trop de requêtes. Réessayez dans une minute.",
) => res.set("Retry-After", "60").status(429).json({ error });

const tooManyLogins = (res: Response) =>
  tooManyRequests(res, "Trop de tentatives. Réessayez dans une minute.");
const sessionPaths = ["/api/admin/session", "/api/session"];

export function createApp({
  store,
  token,
  clock = () => new Date(),
  libraryConfigured = false,
  workSourceConfigured = false,
  secureCookies = false,
  previousNamespace,
  privateMode = true,
  viewerToken,
  sessionStore,
  botId,
  zipLimits,
  publicOrigin,
  siteName,
  accountLogin,
  oauthFetch,
  corpusAccess,
  corpusSync,
  writeBudget,
  clientAddress = (req) => req.socket.remoteAddress || "unknown",
  sendBody,
}: AppOptions) {
  if (
    typeof token !== "string" ||
    token.length < 32 ||
    (viewerToken && (viewerToken.length < 32 || viewerToken === token))
  )
    throw new Error("Clés privées absentes, trop courtes ou identiques.");
  const app = express();
  app.set("case sensitive routing", true);
  const sessions = sessionStore || new Map<string, Session>();
  const cookieNames = sessionCookieNames(previousNamespace);
  const previous = previousInstallationNamespace(previousNamespace);
  const presentedSessions = (req: Request) =>
    sessionCookieValues(req.headers.cookie, cookieNames);
  const readers = new ReaderAccess(store.db, accountLogin?.email);
  const allowFailedLogin = loginLimit();
  const allowSessionLogin = requestLimit(120);
  const allowAdminRequest = requestLimit(120);
  // One browser manifest can send a request for each of its 1,000 records.
  const allowImportRequest = requestLimit(1_200);
  // scripts/measure-reading-index.mjs advances in fast batches; the index still
  // enforces a single active step and its daily read/write budgets.
  const allowIndexRequest = requestLimit(1_200);
  const hasAdminKey = (req: Request) =>
    equal(req.get("authorization")?.replace(/^Bearer /, ""), token);
  const exporting = new Set<string>();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
    });
    if (req.path.startsWith("/api/"))
      res.set("Cache-Control", "private, no-store");
    next();
  });
  // Keep an explicit tombstone so the SPA fallback cannot revive this URL.
  app.all("/feed.xml", (_req, res) => {
    res.set("Cache-Control", "no-store").status(410).end();
  });
  // `principal` shares an allowance; `client` tells its sessions apart.
  type Identity = { role: Role; principal: string; client: string };
  const identities = new WeakMap<Request, Identity | null>();
  const lookupIdentity = (req: Request): Identity | null => {
    if (hasAdminKey(req))
      return { role: "admin", principal: "role:admin", client: "admin" };
    const [id] = presentedSessions(req);
    const session = id && sessions.get(id);
    if (!session || session.expiry <= Date.now()) return null;
    if (session.grantId)
      return session.role === "reader" && readers.active(session.grantId)
        ? {
            role: "reader",
            principal: `grant:${session.grantId}`,
            client: session.grantId,
          }
        : null;
    return {
      role: session.role,
      principal: `role:${session.role}`,
      client: id,
    };
  };
  const identity = (req: Request) => {
    if (!identities.has(req)) identities.set(req, lookupIdentity(req));
    return identities.get(req)!;
  };
  const role = (req: Request) => {
    return identity(req)?.role || null;
  };
  const authed = (req: Request) => role(req) === "admin";
  // Several visitors can share one address: a separate interface or a NAT. Only
  // refused requests use the address quota, so they cannot block a valid session.
  // Check before reading a request body.
  app.use("/api/admin", (req, res, next) => {
    const path = (req.baseUrl + req.path).replace(/\/$/, "");
    // Login has its own limits; probing or closing a session stays available.
    if (path === "/api/admin/session") return next();
    // Batch maintenance already presents the admin key and needs no session lookup.
    if (hasAdminKey(req)) {
      if (
        req.method === "POST" &&
        path === "/api/admin/search-index" &&
        !allowIndexRequest(clientAddress(req))
      )
        return tooManyRequests(res);
      return next();
    }
    const allow =
      req.method === "POST" && path === "/api/admin/import"
        ? allowImportRequest
        : allowAdminRequest;
    const session = authed(req) && identity(req)?.client;
    if (
      !allow(session ? `session:${session}` : `address:${clientAddress(req)}`)
    )
      return tooManyRequests(res);
    next();
  });
  // People sharing one key must not exhaust each other's download slots.
  const downloadClient = (req: Request) =>
    authed(req)
      ? undefined
      : `reader:${identity(req)?.client || clientAddress(req)}`;
  const exportPrincipal = (req: Request) =>
    identity(req)?.principal || `address:${clientAddress(req)}`;
  const issueSession = (
    req: Request,
    res: Response,
    sessionRole: "admin" | "reader",
    grantId?: string,
  ) => {
    if (!(sessions instanceof Map)) sessions.prune();
    else
      for (const [key, value] of sessions)
        if (value.expiry < Date.now()) sessions.delete(key);
    for (const previous of presentedSessions(req)) sessions.delete(previous);
    const session = randomBytes(32).toString("hex");
    sessions.set(session, {
      expiry: Date.now() + 8 * 3600000,
      role: sessionRole,
      ...(grantId ? { grantId } : {}),
    });
    res.cookie(SESSION_COOKIE_NAME, session, {
      httpOnly: true,
      sameSite: "strict",
      secure: secureCookies,
      maxAge: 8 * 3600000,
    });
  };
  mountAccountLogin(app, {
    db: store.db,
    config: accountLogin,
    publicOrigin,
    siteName,
    request: oauthFetch,
    clientAddress,
    readers,
    stateSecret: token,
    issueSession: (req, res, grantId) =>
      issueSession(req, res, grantId ? "reader" : "admin", grantId),
  });
  const accessInfo = (currentRole: Role | null): Access => ({
    private: privateMode,
    allowed: !privateMode || Boolean(currentRole),
    role: currentRole,
    providers: Object.keys(accountLogin?.providers || {}) as (
      "google" | "github"
    )[],
    uploadLimits: {
      fileBytes: 10 * 1024 * 1024,
      archiveBytes: zipLimits?.archiveBytes || 25 * 1024 * 1024,
      totalBytes: zipLimits?.totalBytes || 100 * 1024 * 1024,
    },
  });
  app.get("/api/access", (req, res) => res.json(accessInfo(role(req))));
  app.get("/api/page-data", async (req, res) => {
    const view = req.query.view;
    if (
      typeof view !== "string" ||
      !pageViews.includes(view as PageView) ||
      Object.keys(req.query).some(
        (key) => !["view", "query", "id"].includes(key),
      ) ||
      (req.query.query !== undefined &&
        (typeof req.query.query !== "string" ||
          req.query.query.length > 12000)) ||
      (req.query.id !== undefined &&
        (typeof req.query.id !== "string" || req.query.id.length > 200))
    )
      return res.status(400).json({ error: "Page invalide." });
    const access = accessInfo(role(req));
    const seeds: Seeds = {};
    if (access.allowed) {
      const query = new URLSearchParams(String(req.query.query || ""));
      for (const path of pagePaths(
        view as PageView,
        query,
        String(req.query.id || ""),
        access.role === "admin",
      )) {
        try {
          seeds[path] = {
            loading: false,
            data: await readPage(path, access.role),
            error: "",
          };
        } catch (error) {
          seeds[path] = {
            loading: false,
            data: null,
            error: errorMessage(error),
          };
        }
      }
    }
    res.json({ access, seeds });
  });
  app.use((req, res, next) => {
    const protectedPath =
      req.path.startsWith("/api/") &&
      !["/api/health", "/api/session", "/api/admin/session"].includes(req.path);
    if (privateMode && protectedPath && !role(req))
      return res
        .status(401)
        .json({ error: "Accès privé : authentification requise." });
    next();
  });
  app.use(["/api/admin", "/api/session"], (req, res, next) => {
    if (req.method !== "GET" && req.get("origin")) {
      let origin;
      try {
        origin = new URL(req.get("origin")!);
      } catch {
        return res.status(403).json({ error: "Origine refusée." });
      }
      if (origin.host !== req.get("host") && origin.origin !== publicOrigin)
        return res.status(403).json({ error: "Origine refusée." });
    }
    if (
      req.originalUrl.split("?")[0] === "/api/session" ||
      req.path === "/session"
    )
      return next();
    if (!authed(req))
      return res.status(401).json({ error: "Authentification requise." });
    next();
  });
  app.post(
    "/api/admin/import-zip",
    express.raw({
      type: "application/zip",
      limit: zipLimits?.archiveBytes || "25mb",
    }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body))
        return res.status(400).json({ error: "Une archive ZIP est requise." });
      try {
        const records = await readZip(req.body, zipLimits);
        res.json(importWithinBudget(() => store.import(records, clock())));
      } catch (error) {
        res.status(400).json({ error: errorMessage(error) });
      }
    },
  );
  // A login carries one short key: refuse larger bodies before parsing them.
  const readLogin = express.json({ limit: "4kb" });
  app.post(sessionPaths, (req, res, next) =>
    // Answer here: the default handler would log the submitted body.
    readLogin(req, res, (error?: { status?: number }) => {
      if (!error) return next();
      if (!allowFailedLogin(clientAddress(req))) return tooManyLogins(res);
      res.status(error.status || 400).json({ error: "Requête invalide." });
    }),
  );
  // Anonymous requests have no other body to read, whatever their route.
  const readBody = express.json({ limit: "16mb" });
  app.use((req, res, next) => (role(req) ? readBody(req, res, next) : next()));
  if (corpusAccess) mountCorpus(app, corpusAccess, downloadClient, sendBody);
  const catalog = documentCatalog(store, corpusAccess?.corpus);
  const home = homeDocuments(store, catalog);
  app.get("/api/home-documents", (_req, res) =>
    res.json({ documents: home.read().documents }),
  );
  app.get("/api/admin/home-documents", (_req, res) => res.json(home.read()));
  app.post("/api/admin/home-documents", (req, res) => {
    try {
      res.json(home.select(req.body?.ids));
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });
  const publications = publicationCatalog(
    store,
    !!corpusAccess,
    corpusAccess?.corpus.visible,
  );
  const catalogPage = (query: URLSearchParams) => {
    const offset = Number(query.get("offset") || 0),
      limit = Number(query.get("limit") || 24);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new Error("Pagination invalide.");
    return catalog.list(
      (query.get("q") || "").slice(0, 300),
      query.get("category") || "",
      offset,
      limit,
      searchOptions(query),
      corpusAccess?.reading,
    );
  };
  app.get("/api/document-catalog", (req, res) => {
    try {
      res.json(
        catalogPage(new URL(req.originalUrl, "http://local").searchParams),
      );
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });
  app.get("/api/health", (req, res) => {
    store.getSetting("lastDailyDate");
    res.json({ ok: true });
  });
  app.get("/api/search-index", (_req, res) =>
    res.json(corpusAccess?.reading?.status() || null),
  );
  app.post("/api/admin/search-index", async (req, res) => {
    if (!authed(req))
      return res.status(401).json({ error: "Accès administrateur requis." });
    const reading = corpusAccess?.reading;
    if (!reading) return res.status(404).json({ error: "Index indisponible." });
    if (!["enable", "pause", "step"].includes(req.body?.action))
      return res.status(400).json({ error: "Action invalide." });
    if (req.body.action !== "step")
      reading.configure(req.body.action === "enable");
    const status =
      req.body.action === "step" ? await reading.step() : reading.status();
    await corpusAccess?.scheduleReading?.();
    res.json(status);
  });
  const overview = () => {
    const documents = catalog.all();
    const published = publications.all();
    const librarySync = librarySyncStatus(
      store,
      corpusAccess?.corpus,
      libraryConfigured,
      workSourceConfigured,
      Boolean(corpusSync),
    );
    return {
      documents: documents.documents.length,
      corpusFiles: documents.corpusFiles,
      revisions: documents.revisions,
      publications: published.length,
      latest: published[0] || null,
      nextPublication: nextPublication(clock()),
      timezone: "Europe/Paris",
      hour: "20:00",
      uploadLimits: {
        fileBytes: 10 * 1024 * 1024,
        archiveBytes: zipLimits?.archiveBytes || 25 * 1024 * 1024,
        totalBytes: zipLimits?.totalBytes || 100 * 1024 * 1024,
      },
      lastCheck: store.getSetting("lastPublicationCheck"),
      libraryConnected:
        libraryConfigured ||
        workSourceConfigured ||
        Boolean(corpusSync) ||
        !!librarySync.lastCompletedAt,
      libraryLastSync: librarySync.lastCompletedAt,
      librarySyncFailed:
        librarySync.lastAttempt?.outcome === "failed" ||
        Boolean(store.getSetting("librarySyncError")),
      librarySync,
      coverage:
        store.getSetting("coverage") ||
        (documents.documents.length
          ? "Corpus importé ; exhaustivité et versions antérieures à vérifier"
          : "Import de la librairie en attente"),
    };
  };
  app.get("/api/overview", (_req, res) => res.json(overview()));
  const readPage = async (
    path: string,
    currentRole: Role | null,
  ): Promise<unknown> => {
    const url = new URL(path, "http://local"),
      query = url.searchParams;
    switch (url.pathname) {
      case "/api/overview":
        return overview();
      case "/api/document-catalog":
        return catalogPage(query);
      case "/api/home-documents":
        return { documents: home.read().documents };
      case "/api/admin/home-documents":
        if (currentRole !== "admin")
          throw new Error("Authentification requise.");
        return home.read();
      case "/api/publication-catalog":
        return publications.list(0, 20, query.get("publication") || "");
      case "/api/admin/session":
        return { authenticated: currentRole === "admin" };
      case "/api/admin/status":
        if (currentRole !== "admin")
          throw new Error("Authentification requise.");
        return adminStatus();
      case "/api/admin/readers":
        if (currentRole !== "admin")
          throw new Error("Authentification requise.");
        return readerStatus();
      case "/api/corpus":
        if (!corpusAccess) throw new Error("Corpus indisponible.");
        return corpusCatalog(corpusAccess, query);
      case "/api/corpus/file":
        if (!corpusAccess) throw new Error("Corpus indisponible.");
        return corpusInfo(corpusAccess, query);
      default: {
        if (!url.pathname.startsWith("/api/documents/"))
          throw new Error("Page invalide.");
        const version = query.has("version")
          ? Number(query.get("version"))
          : null;
        if (version !== null && (!Number.isSafeInteger(version) || version < 1))
          throw new Error("Version invalide.");
        const doc = store.document(
          decodeURIComponent(url.pathname.slice("/api/documents/".length)),
          version,
        );
        if (!doc) throw new Error("Document publié introuvable.");
        const linkRoots = corpusAccess?.corpus.linkRoots();
        return {
          ...doc,
          ...(linkRoots?.length ? { linkRoots } : {}),
          body: "",
        };
      }
    }
  };
  app.get("/api/documents", (req, res) =>
    res.json(
      store.list({
        q: String(req.query.q || "").slice(0, 300),
        category: String(req.query.category || ""),
      }),
    ),
  );
  app.get("/api/documents/:id", (req, res) => {
    const version =
      req.query.version === undefined ? null : Number(req.query.version);
    if (version !== null && (!Number.isSafeInteger(version) || version < 1))
      return res.status(400).json({ error: "Version invalide." });
    const doc = store.document(String(req.params.id), version);
    if (!doc)
      return res.status(404).json({ error: "Document publié introuvable." });
    const linkRoots = corpusAccess?.corpus.linkRoots();
    return res.json({
      ...doc,
      ...(linkRoots?.length ? { linkRoots } : {}),
      body: req.query.metadata === "1" ? "" : doc.body,
    });
  });
  app.get("/api/documents/:id/download/:version", (req, res) => {
    const version = Number(req.params.version);
    if (!Number.isSafeInteger(version) || version < 1)
      return res.status(400).json({ error: "Version invalide." });
    const doc = store.download(String(req.params.id), version);
    if (!doc)
      return res.status(404).json({ error: "Fichier publié introuvable." });
    res.set("Content-Security-Policy", "default-src 'none'; sandbox");
    res
      .attachment(doc.filename)
      .type("application/octet-stream")
      .send(Buffer.from(doc.blob));
  });
  app.get("/api/publications", (req, res) => res.json(store.publications()));
  app.get(
    ["/api/publication-catalog", "/api/publication-catalog/:id"],
    (req, res) => {
      const offset = Number(req.query.offset || 0),
        limit = req.params.id ? 50 : 20;
      if (!Number.isSafeInteger(offset) || offset < 0)
        return res.status(400).json({ error: "Pagination invalide." });
      const result = req.params.id
        ? publications.details(String(req.params.id), offset, limit)
        : publications.list(offset, limit, String(req.query.publication || ""));
      return result
        ? res.json(result)
        : res.status(404).json({ error: "Publication introuvable." });
    },
  );
  app.get("/api/export", async (req, res) => {
    const principal = exportPrincipal(req);
    if (exporting.has(principal))
      return tooManyRequests(
        res,
        "Un export est déjà en cours avec cet accès. Réessayez après sa fin.",
      );
    exporting.add(principal);
    try {
      res.attachment("cahier-de-corpus-archives.json").type("application/json");
      const archive = archiveExport(store, clock());
      if (sendBody) return await sendBody(res, textStream(archive));
      await pipeline(
        Readable.from(archive, {
          objectMode: false,
          highWaterMark: 65536,
        }),
        res,
        { signal: AbortSignal.timeout(120000) },
      );
    } catch {
      if (!res.destroyed) res.destroy();
    } finally {
      exporting.delete(principal);
    }
  });
  app.get("/api/admin/session", (req, res) =>
    res.json({ authenticated: authed(req) }),
  );
  app.post(sessionPaths, (req, res) => {
    if (botId?.required) {
      if (!validBotIdSecret(botId.secret))
        return res
          .status(503)
          .json({ error: "La connexion est momentanément indisponible." });
      const path =
        req.path.replace(/\/$/, "") === "/api/session"
          ? "/api/session"
          : "/api/admin/session";
      if (
        !verifyBotIdProof(
          botId.secret,
          path,
          req.body?.token,
          req.get(BOTID_PROOF_HEADER),
        ) &&
        !(
          previous &&
          verifyBotIdProof(
            botId.secret,
            path,
            req.body?.token,
            req.get(`x-${previous}-botid-proof`),
            Date.now(),
            previous,
          )
        )
      )
        return allowSessionLogin(`refused:${clientAddress(req)}`)
          ? res
              .status(403)
              .json({ error: "Vérification du navigateur requise." })
          : tooManyRequests(res);
    }
    const validAdmin =
      typeof req.body?.token === "string" && equal(req.body.token, token);
    const validReader =
      req.path === "/api/session" &&
      viewerToken &&
      typeof req.body?.token === "string" &&
      equal(req.body.token, viewerToken);
    const grantId =
      !validAdmin && !validReader && req.path === "/api/session"
        ? readers.key(req.body?.token)
        : undefined;
    if (!validAdmin && !validReader && !grantId) {
      if (!allowFailedLogin(clientAddress(req))) return tooManyLogins(res);
      return res.status(401).json({ error: "Clé incorrecte." });
    }
    // Each valid login writes a session. Count it for the key that was used, so
    // other keys and refused attempts from the same address do not consume it.
    const account = validAdmin ? "admin" : (grantId ?? "reader");
    if (!allowSessionLogin(`${account}:${clientAddress(req)}`))
      return tooManyRequests(res);
    if (grantId) readers.used(grantId);
    issueSession(req, res, validAdmin ? "admin" : "reader", grantId);
    res.json({ authenticated: true });
  });
  app.delete(["/api/admin/session", "/api/session"], (req, res) => {
    for (const id of presentedSessions(req)) sessions.delete(id);
    for (const name of cookieNames) res.clearCookie(name);
    res.json({ authenticated: false });
  });
  const adminStatus = () => ({
    pending: store.pendingCount(),
    documents: store.list({ pending: true }),
    librarySyncError: store.getSetting("librarySyncError"),
    corpusPending: corpusAccess?.corpus.pending() || null,
    corpusAvailable: !!corpusAccess,
    ...(corpusSync ? { corpusSyncAvailable: true } : {}),
    ...(corpusAccess?.storage ? { corpusStorage: corpusAccess.storage() } : {}),
  });
  app.get("/api/admin/status", (_req, res) => res.json(adminStatus()));
  if (corpusSync) {
    app.get("/api/admin/corpus-sync", (_req, res) =>
      res.json(corpusSync.status()),
    );
    app.post("/api/admin/corpus-sync", (_req, res) => {
      res.status(202).json(corpusSync.queue());
    });
  }
  app.get("/api/admin/corpus-r2", (_req, res) => {
    if (!corpusAccess?.r2Status) return res.json({ phase: "disabled" });
    res.json(corpusAccess.r2Status());
  });
  app.post("/api/admin/corpus-r2", async (req, res) => {
    if (!corpusAccess?.r2Maintenance)
      return res.status(404).json({ error: "CORPUS_R2_DISABLED" });
    try {
      res.json(
        await corpusAccess.r2Maintenance(req.body?.action, req.body?.runId),
      );
    } catch (error) {
      res
        .status(409)
        .json({ error: transferFailure(error, "CORPUS_R2_UNAVAILABLE") });
    }
  });
  const readerStatus = () => ({
    grants: readers.list(),
    googleAvailable: Boolean(accountLogin?.providers.google),
  });
  app.get("/api/admin/readers", (_req, res) => res.json(readerStatus()));
  app.post("/api/admin/readers", (req, res) => {
    try {
      res.status(201).json(readers.create(req.body));
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });
  app.delete("/api/admin/readers/:id", (req, res) => {
    readers.revoke(String(req.params.id));
    res.json({ revoked: true });
  });
  const importWithinBudget = <T>(write: () => T): T =>
    !writeBudget
      ? write()
      : store.db.transaction(() => {
          const result = write();
          if (writeBudget && writeBudget.used() > writeBudget.limit)
            throw new Error("Limite de 50 Mio de la préproduction atteinte.");
          return result;
        });
  app.post("/api/admin/import", (req, res) => {
    try {
      res.json(
        importWithinBudget(() =>
          store.import(req.body?.documents, clock(), {
            historical: req.body?.historical === true,
          }),
        ),
      );
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });
  app.delete("/api/admin/corpus/root-archives", (req, res) => {
    try {
      requireCorpus(corpusAccess?.removeRootArchives, "CORPUS_UNAVAILABLE");
      res.json(corpusAccess.removeRootArchives());
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });
  app.post("/api/admin/publish", async (req, res) => {
    if (req.body?.corpusRunId !== undefined) {
      try {
        requireCorpus(corpusAccess, "CORPUS_UNAVAILABLE");
        requireCorpus(
          typeof req.body.corpusRunId === "string" &&
            /^[a-f0-9]{64}$/.test(req.body.corpusRunId),
          "INVALID_CORPUS_RUN_ID",
        );
        if (
          corpusAccess.beforePublish &&
          corpusAccess.corpus.pending()?.runId === req.body.corpusRunId
        )
          await corpusAccess.beforePublish(req.body.corpusRunId);
        const corpusPublication = corpusAccess.corpus.publishNow(
          req.body.corpusRunId,
          clock(),
        );
        try {
          await corpusAccess.scheduleReading?.();
        } catch {
          console.error("READING_INDEX_SCHEDULE_FAILED");
        }
        return res.json({ corpusPublication });
      } catch (error) {
        return res.status(400).json({ error: errorMessage(error) });
      }
    }
    res.json({ publication: store.publish({ now: clock() }) });
  });
  app.use("/api", (req, res) =>
    res.status(404).json({ error: "Route introuvable." }),
  );
  return app;
}
