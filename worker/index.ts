import type { ErrorRequestHandler } from "express";
import type { Store } from "../server/archive.ts";
import { DurableObject } from "cloudflare:workers";
import { handleAsNodeRequest } from "cloudflare:node";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { createStore } from "../server/archive.ts";
import { createApp } from "../server/app.ts";
import { guardedStream, type SendBody } from "../server/guarded-stream.ts";
import {
  accountLoginConfig,
  type AccountEnvironment,
} from "../server/account-login.ts";
import { nextPublication, tick } from "../server/schedule.ts";
import { durableDatabase, durableSessions } from "./storage.ts";
import type { SessionStore } from "../shared/types.ts";
import { corpusLinkRoots, isCorpusRoot } from "../shared/corpus.ts";
import {
  parseLibraryScope,
  type LibraryScope,
} from "../scripts/library-sync/scope.ts";
import {
  libraryTransfer,
  readLibraryBundle,
  TransferError,
} from "../server/library-transfer.ts";
import { connectionEpoch } from "./connection-epoch.ts";
import { connectionRoute } from "./connection.ts";
import { archive } from "./archive.ts";
import {
  createCorpus,
  CORPUS_MANIFEST_LIMIT,
  parseCorpusManifest,
  requireCorpus,
  type CorpusUploadLot,
} from "../server/corpus.ts";
import {
  readManifest,
  receiveCorpusFile,
  receiveCorpusUpload,
} from "./corpus-transfer.ts";
import { readCorpusPack, PACK_LIMIT } from "../server/corpus-pack.ts";
import { downloadWorkFile } from "../server/work-file.ts";
import {
  dailyQuotaReset,
  isDailyCorpusQuota,
  transferFailure,
} from "../server/transfer-failure.ts";
import { blobKey } from "../server/corpus-blobs.ts";
import {
  createCorpusBlobs,
  type WritableCorpusBlobs,
  type StagedCorpusBlob,
} from "../server/corpus-storage.ts";
import { createCorpusRetention } from "../server/corpus-retention.ts";
import {
  configuredCorpusLimits,
  type CorpusLimitsEnvironment,
} from "../server/corpus-limits.ts";
import { contentIndex, type ContentIndex } from "../server/content-index.ts";

import { PREVIEW_BYTES, previewOrigin } from "../shared/preview.ts";
import { seedPreview } from "../server/preview-fixtures.ts";
import {
  CORPUS_R2_BATCHES_PER_RUN,
  createCorpusR2Rollout,
  type CorpusR2Rollout,
} from "./corpus-r2-rollout.ts";
import {
  corpusR2WorkflowRun,
  type CorpusR2GitHubEnvironment,
} from "./corpus-r2-oidc.ts";

import { configuredSiteName } from "../shared/branding.ts";
import {
  sessionCookieNames,
  sessionCookieValues,
} from "../shared/session-cookie.ts";

type PreviewEnvironment = { CAHIER_PREVIEW_VERCEL_PROJECT_SLUG?: string };

type RetentionEnvironment = Env &
  CorpusLimitsEnvironment &
  PreviewEnvironment & {
    NEXT_PUBLIC_CAHIER_NAME?: string;
    CAHIER_PREVIOUS_NAMESPACE?: string;
    CORPUS_RETENTION_TRIGGER_PERCENT?: string;
    CORPUS_RETENTION_TARGET_PERCENT?: string;
    CORPUS_R2?: R2Bucket;
    CORPUS_R2_SETTINGS?: string;
    CAHIER_CORPUS_FOLDER_ID?: string;
    CAHIER_CORPUS_FOLDER_PATH?: string;
    CAHIER_CORPUS_LINK_ROOTS?: string;
    CAHIER_PREVIOUS_IMPORT_ORIGIN?: string;
    CAHIER_LIBRARY_SCOPE?: string;
  };

function quotaRefusal(error: unknown) {
  if (!isDailyCorpusQuota(transferFailure(error))) return null;
  const wait = Math.ceil((dailyQuotaReset() - Date.now()) / 1000);
  return {
    body: {
      error:
        "Le quota journalier de Cloudflare est atteint. Réessayez après minuit UTC.",
    },
    headers: { "Cache-Control": "no-store", "Retry-After": String(wait) },
  };
}
// Once the daily quota is spent, Cloudflare refuses to start the archive: no
// route can answer until the reset.
function quotaUnavailable(error: unknown) {
  const quota = quotaRefusal(error);
  if (!quota) throw error;
  return Response.json(quota.body, { status: 503, headers: quota.headers });
}

// Names, inside the Durable Object only, the body that replaces an empty one.
const BODY_HEADER = "x-cahier-body";

export class CahierArchive extends DurableObject<RetentionEnvironment> {
  private ready: Promise<void>;
  private store!: Store;
  private port!: number;
  private readonly bodies = new Map<string, ReadableStream<Uint8Array>>();
  // Node responses in a Worker buffer everything at once, whatever the client
  // reads. Large bodies go around them, at the client's pace.
  private readonly sendBody: SendBody = (res, body) =>
    new Promise((resolve) => {
      const id = crypto.randomUUID();
      this.bodies.set(
        id,
        guardedStream(body, {
          paced: true,
          finish: () => {
            this.bodies.delete(id);
            resolve();
          },
        }),
      );
      res.setHeader(BODY_HEADER, id).end();
    });
  private sessions!: SessionStore;
  private library: {
    transfers: ReturnType<typeof libraryTransfer>;
    folderId: string;
    folderPath?: string;
    scope: LibraryScope;
  } | null = null;
  private corpus!: ReturnType<typeof createCorpus>;
  private corpusBlobs!: WritableCorpusBlobs;
  private corpusRetention!: ReturnType<typeof createCorpusRetention>;
  private reading!: ContentIndex;
  private corpusR2: CorpusR2Rollout | null = null;
  // When to set again an alarm that the daily quota refused.
  private alarmRetry: number | null = null;
  constructor(ctx: DurableObjectState, env: RetentionEnvironment) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const token = this.env.CAHIER_ADMIN_TOKEN,
        viewerToken = this.env.CAHIER_VIEWER_TOKEN;
      if (
        !token ||
        !viewerToken ||
        token.length < 32 ||
        viewerToken.length < 32 ||
        token === viewerToken
      )
        throw new Error(
          "Deux clés privées distinctes de 32 caractères minimum sont requises.",
        );
      const db = durableDatabase(ctx.storage);
      this.store = createStore(db, env.CAHIER_PREVIOUS_IMPORT_ORIGIN);
      const preview = this.env.APP_ENV === "preview";
      if (preview)
        previewOrigin(
          this.env.PUBLIC_APP_ORIGIN,
          undefined,
          this.env.CAHIER_PREVIEW_VERCEL_PROJECT_SLUG,
        );
      const { storage, index } = configuredCorpusLimits(env);
      const storageLimits = preview
        ? { files: PREVIEW_BYTES, database: PREVIEW_BYTES }
        : storage;
      const accountLogin = preview
        ? undefined
        : accountLoginConfig(this.env as Env & AccountEnvironment);
      this.sessions = durableSessions(
        db,
        token +
          ":" +
          viewerToken +
          (accountLogin ? ":" + JSON.stringify(accountLogin) : ""),
      );
      const folderId = preview ? undefined : env.CAHIER_CORPUS_FOLDER_ID;
      const folderPath = folderId
        ? env.CAHIER_CORPUS_FOLDER_PATH?.trim() || undefined
        : undefined;
      if (folderPath && !isCorpusRoot(folderPath))
        throw new Error("CAHIER_CORPUS_FOLDER_PATH_INVALID");
      if (
        folderId &&
        /^[a-f0-9]{32}$/.test(folderId) &&
        env.CAHIER_LIBRARY_SCOPE
      ) {
        const scope = parseLibraryScope(env.CAHIER_LIBRARY_SCOPE);
        this.library = {
          transfers: libraryTransfer(this.store, scope),
          folderId,
          folderPath,
          scope,
        };
      }
      this.corpus = createCorpus(this.store, folderId, {
        folderPath,
        linkRoots: corpusLinkRoots(env.CAHIER_CORPUS_LINK_ROOTS),
      });
      this.corpusRetention = createCorpusRetention(
        this.store,
        () => ctx.storage.sql.databaseSize,
        storageLimits,
        {
          background: !preview,
          triggerPercent: Number(env.CORPUS_RETENTION_TRIGGER_PERCENT ?? 85),
          targetPercent: Number(env.CORPUS_RETENTION_TARGET_PERCENT ?? 75),
          databaseReserved: () => this.corpusBlobs.databaseReserved(),
          protectR2Mirrors:
            !preview &&
            Boolean(
              env.CORPUS_R2 ||
              db
                .prepare(
                  "SELECT 1 FROM sqlite_schema WHERE name='corpus_r2_objects' AND type='table'",
                )
                .get(),
            ),
          protectReferenced: () =>
            this.corpusR2?.preserveSqliteInventory() ?? false,
          forecastExclusions: () =>
            this.corpusR2 ? this.corpusR2.sqliteForecastExclusions() : [],
        },
      );
      this.corpusBlobs = createCorpusBlobs(
        db,
        storageLimits.files,
        () => ctx.storage.sql.databaseSize,
        this.corpusRetention.makeRoom,
        () => {
          if (this.corpusRetention.wake()) ctx.waitUntil(this.schedule());
        },
        storageLimits.database,
      );
      if (!preview) {
        this.corpusR2 = createCorpusR2Rollout(
          this.store,
          this.corpusBlobs,
          env.CORPUS_R2,
          env.CORPUS_R2_SETTINGS,
          () => ctx.waitUntil(this.schedule()),
        );
      }
      const blobs = this.corpusR2 ?? this.corpusBlobs;
      this.reading = contentIndex(
        this.store,
        { corpus: this.corpus, blobs, hasOriginal: this.corpusR2?.has },
        () => ctx.storage.sql.databaseSize,
        { limits: index, databaseLimit: storageLimits.database },
      );
      const app = createApp({
        store: this.store,
        token,
        viewerToken,
        privateMode: true,
        workSourceConfigured: Boolean(folderId),
        clientAddress: (req) => req.get("x-cahier-client-address") || "unknown",
        publicOrigin: this.env.PUBLIC_APP_ORIGIN,
        siteName: configuredSiteName(this.env.NEXT_PUBLIC_CAHIER_NAME),
        secureCookies: this.env.SECURE_COOKIES !== "false",
        previousNamespace: this.env.CAHIER_PREVIOUS_NAMESPACE,
        accountLogin,
        sessionStore: this.sessions,
        sendBody: this.sendBody,
        botId: {
          required: this.env.CAHIER_BOTID_REQUIRED === "true",
          secret: (this.env as Env & { CAHIER_BOTID_SECRET?: string })
            .CAHIER_BOTID_SECRET,
        },
        writeBudget: preview
          ? { used: () => ctx.storage.sql.databaseSize, limit: PREVIEW_BYTES }
          : undefined,
        corpusAccess: {
          reading: this.reading,
          scheduleReading: () => this.schedule(),
          corpus: this.corpus,
          blobs,
          storage: () => this.corpusRetention.status(this.corpusBlobs.pinned()),
          r2Status: this.corpusR2?.snapshot,
          r2Maintenance: this.corpusR2
            ? async (action, runId) => {
                const result = await this.corpusR2!.execute(action, runId);
                await this.schedule();
                return result;
              }
            : undefined,
          beforePublish: this.corpusR2
            ? async (runId) => {
                requireCorpus(
                  await this.corpusR2!.checkAvailability(runId),
                  "CORPUS_R2_VERIFICATION_PENDING",
                );
              }
            : undefined,
          removeRootArchives: () =>
            this.corpusRetention.removeRootArchives(this.corpusBlobs.pinned()),
        },
        zipLimits: {
          archiveBytes: 10 * 1024 * 1024,
          totalBytes: 20 * 1024 * 1024,
        },
      });
      const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
        const quota = quotaRefusal(error);
        if (quota) return res.status(503).set(quota.headers).json(quota.body);
        res.status(error.status || 500).json({
          error:
            error.status === 413
              ? "Lot trop volumineux."
              : "La requête a échoué.",
        });
      };
      app.use(errorHandler);
      const server = createServer(app).listen(0);
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Port HTTP Cloudflare indisponible.");
      this.port = address.port;
      if (preview) await seedPreview(this.store, this.corpus, this.corpusBlobs);
      else {
        this.corpusRetention.wake();
        // Reading must stay possible when only the writes are refused.
        try {
          tick(this.store);
          if (!this.corpusR2) this.corpus.publishDue();
        } catch (error) {
          this.pauseForQuota(error);
        }
        await this.schedule();
      }
    });
  }
  private async started() {
    await this.ready;
    // Without an alarm, only a request can resume the background work.
    if (this.alarmRetry !== null && this.alarmRetry <= Date.now()) {
      this.alarmRetry = null;
      this.ctx.waitUntil(this.schedule());
    }
  }
  async fetch(request: Request) {
    await this.started();
    const response = await handleAsNodeRequest(this.port, request);
    const id = response.headers.get(BODY_HEADER);
    if (!id) return response;
    const body = this.bodies.get(id);
    const headers = new Headers(response.headers);
    headers.delete(BODY_HEADER);
    const { status } = response;
    if (request.method !== "HEAD")
      return new Response(body, { status, headers });
    await body?.cancel();
    return new Response(null, { status, headers });
  }
  async connectionIdentity(cookie: string) {
    await this.started();
    const [id] = sessionCookieValues(
      cookie,
      sessionCookieNames(this.env.CAHIER_PREVIOUS_NAMESPACE),
    );
    const session = id ? this.sessions.get(id) : undefined;
    return session?.role === "admin" && session.expiry > Date.now()
      ? {
          userId: this.store.getSetting("instanceId"),
          epoch: connectionEpoch(this.env),
        }
      : null;
  }
  async connectionUserId() {
    await this.started();
    return this.store.getSetting("instanceId");
  }
  async libraryStatus() {
    await this.started();
    if (!this.library) return { error: "LIBRARY_SCOPE_NOT_CONFIGURED" };
    try {
      return this.library.transfers.status();
    } catch (error) {
      return {
        error:
          error instanceof TransferError ? error.code : "TRANSFER_UNAVAILABLE",
      };
    }
  }
  async libraryPreview(bytes: Uint8Array) {
    await this.started();
    if (!this.library) return { error: "LIBRARY_SCOPE_NOT_CONFIGURED" };
    const { transfers, folderId, folderPath, scope } = this.library;
    try {
      return transfers.preview(
        await readLibraryBundle(
          Buffer.from(bytes),
          folderId,
          scope,
          folderPath,
        ),
      );
    } catch (error) {
      return {
        error:
          error instanceof TransferError ? error.code : "TRANSFER_UNAVAILABLE",
      };
    }
  }
  async libraryApply(bytes: Uint8Array, proposalId: string) {
    await this.started();
    if (!this.library) return { error: "LIBRARY_SCOPE_NOT_CONFIGURED" };
    const { transfers, folderId, folderPath, scope } = this.library;
    try {
      return transfers.apply(
        await readLibraryBundle(
          Buffer.from(bytes),
          folderId,
          scope,
          folderPath,
        ),
        proposalId,
      );
    } catch (error) {
      return {
        error:
          error instanceof TransferError ? error.code : "TRANSFER_UNAVAILABLE",
      };
    }
  }
  async publishDue() {
    await this.ready;
    if (this.env.APP_ENV === "preview") return null;
    try {
      const now = new Date();
      const quotaUntil = this.corpusRetention.quotaUntil();
      if (quotaUntil !== null && quotaUntil > now.getTime()) return null;
      const publication = tick(this.store, now);
      if (!this.corpusR2) this.corpus.publishDue(now);
      else {
        const pending = this.corpus.pending();
        if (
          pending &&
          Date.parse(pending.releaseAt) <= now.getTime() &&
          this.r2PublicationRetry() <= now.getTime()
        ) {
          try {
            const available = await this.corpusR2.checkAvailability(
              pending.runId,
            );
            if (available && this.corpus.pending()?.runId === pending.runId)
              this.corpus.publishDue(now);
            if (this.r2PublicationRetry())
              this.store.setSetting("corpusR2PublicationRetry", "");
          } catch (error) {
            const code = transferFailure(error);
            if (!code.startsWith("CORPUS_R2_")) throw error;
            this.store.setSetting(
              "corpusR2PublicationRetry",
              String(now.getTime() + 5 * 60_000),
            );
            this.store.setSetting(
              "corpusLastAttempt",
              JSON.stringify({
                at: now.toISOString(),
                operation: "publish",
                outcome: "failed",
                code,
              }),
            );
          }
        }
        const r2Cleanup = this.corpusR2.nextCleanup();
        if (r2Cleanup !== null && r2Cleanup <= now.getTime())
          await this.corpusR2.cleanup();
      }
      const cleanup = this.corpusRetention.next();
      if (cleanup !== null && cleanup <= now.getTime())
        this.corpusRetention.step(this.corpusBlobs.pinned(), now.getTime());
      else await this.reading.step(now);
      return publication;
    } catch (error) {
      this.pauseForQuota(error);
      return null;
    } finally {
      await this.schedule();
    }
  }
  private r2PublicationRetry() {
    return this.corpusR2
      ? Number(this.store.getSetting("corpusR2PublicationRetry") || 0)
      : 0;
  }
  private pauseForQuota(error: unknown) {
    const code = transferFailure(error);
    if (!isDailyCorpusQuota(code)) throw error;
    this.corpusRetention.pauseForQuota(code);
  }
  private nextAlarm() {
    const now = Date.now();
    const quotaUntil = this.corpusRetention.quotaUntil();
    if (quotaUntil !== null && quotaUntil > now) return quotaUntil;
    const pending = this.corpus.pending();
    return Math.min(
      Date.parse(nextPublication(new Date(now))),
      pending
        ? Math.max(
            now + 1000,
            Date.parse(pending.releaseAt),
            this.r2PublicationRetry(),
          )
        : Infinity,
      this.reading.next() ?? Infinity,
      this.corpusRetention.next() ?? Infinity,
      this.corpusR2?.nextCleanup() ?? Infinity,
    );
  }
  private async schedule() {
    if (this.env.APP_ENV === "preview") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    try {
      const current = await this.ctx.storage.getAlarm();
      const next = this.nextAlarm();
      // Setting an alarm costs one written row, even for the same time.
      if (next !== current || next <= Date.now())
        await this.ctx.storage.setAlarm(next);
      this.alarmRetry = null;
    } catch (error) {
      this.pauseForQuota(error);
      this.alarmRetry = this.corpusRetention.quotaUntil();
    }
  }
  async alarm() {
    await this.publishDue();
  }
  async corpusR2CopyBatch(run: string, index = 1) {
    await this.started();
    return (
      this.corpusR2?.copyBatch(run, index) ?? {
        status: "paused",
        copied: 0,
        bytes: 0,
        reason: "CORPUS_R2_MIGRATION_NOT_READY",
      }
    );
  }
  async corpusOperation(operation: string, args: Record<string, unknown>) {
    await this.started();
    if (this.env.APP_ENV === "preview")
      return { error: "WORK_DISABLED_IN_PREVIEW" };
    const folderId = this.env.CAHIER_CORPUS_FOLDER_ID;
    if (
      this.env.APP_ENV === "production" &&
      !/^[a-f0-9]{32}$/.test(folderId ?? "")
    )
      return { error: "CORPUS_FOLDER_NOT_CONFIGURED" };
    const phase = operation.replace(/^upload-(begin|commit)$/, "$1");
    const tracked = phase === "begin" || phase === "commit";
    const previousAlarm = this.corpusRetention.next();
    const at = new Date().toISOString();
    const record = (outcome: string, code?: string) => {
      if (tracked)
        this.store.setSetting(
          "corpusLastAttempt",
          JSON.stringify({
            at,
            operation: phase,
            outcome,
            ...(code ? { code } : {}),
          }),
        );
    };
    const finish = <T>(value: T) => {
      record("success");
      return value;
    };
    try {
      record("running");
      if (operation === "begin") {
        const manifest = parseCorpusManifest(
          await readManifest(String(args.url)),
          folderId,
          folderId
            ? this.env.CAHIER_CORPUS_FOLDER_PATH?.trim() || undefined
            : undefined,
        );
        this.corpusRetention.makeRoom(
          0,
          3 * CORPUS_MANIFEST_LIMIT,
          this.corpusBlobs.pinned(),
        );
        const started = this.corpus.begin(manifest);
        if (started.run?.state === "staging")
          this.corpusRetention.anticipate(started.run.id);
        return finish({ ...started, storage: this.corpusRetention.progress() });
      }
      if (operation === "upload-begin") {
        this.corpusRetention.makeRoom(
          0,
          3 * CORPUS_MANIFEST_LIMIT,
          this.corpusBlobs.pinned(),
        );
        const started = this.corpus.beginUploads(args.lot as CorpusUploadLot);
        if (started.state === "staging")
          this.corpusRetention.anticipate(started.runId);
        return finish({ ...started, storage: this.corpusRetention.progress() });
      }
      if (operation === "upload")
        return await receiveCorpusUpload(
          this.corpus,
          (libraryId, key) =>
            this.corpusR2?.writer(libraryId, key) ?? this.corpusBlobs,
          String(args.runId),
          String(args.libraryId),
          args.body as ReadableStream<Uint8Array>,
        );
      if (operation === "upload-commit") {
        const receipt = this.corpus.commitUploads(
          String(args.runId),
          Number(args.removed) || 0,
        );
        await this.schedule();
        return finish(receipt);
      }
      if (operation === "upload-list")
        return this.corpus.receivedFiles(Number(args.offset) || 0);
      if (operation === "status")
        return {
          ...this.corpus.status(
            args.runId ? String(args.runId) : undefined,
            Number(args.offset) || 0,
          ),
          storage: this.corpusRetention.progress(),
        };
      if (operation === "file")
        return await receiveCorpusFile(
          this.corpus,
          this.corpusR2?.writer(
            String(args.libraryId),
            blobKey(String(args.sha256)),
          ) ?? this.corpusBlobs,
          String(args.runId),
          String(args.libraryId),
          String(args.url),
          args.metadataAfter,
          String(args.sha256),
        );
      if (operation === "pack") {
        const runId = String(args.runId);
        const files = await readCorpusPack(
          await downloadWorkFile(String(args.url), fetch, PACK_LIMIT),
          this.corpus,
          runId,
        );
        const targets = new Map<string, WritableCorpusBlobs>();
        const groups = new Map<
          WritableCorpusBlobs,
          { key: string; bytes: number }[]
        >();
        for (const file of files) {
          const key = blobKey(file.sha256);
          const target =
            this.corpusR2?.writer(file.libraryId, key) ?? this.corpusBlobs;
          // A shared digest needs just one backend. Prefer R2 if either file is part of its pilot.
          if (!targets.has(key) || target !== this.corpusBlobs)
            targets.set(key, target);
        }
        for (const file of files) {
          const key = blobKey(file.sha256);
          const target = targets.get(key)!;
          const group = groups.get(target) ?? [];
          group.push({ key, bytes: file.data.length });
          groups.set(target, group);
        }
        const releases = [...groups].map(([target, group]) =>
          target.hold(group.map((file) => file.key)),
        );
        const staged = new Map<string, StagedCorpusBlob>();
        try {
          for (const [target, group] of groups) target.prepare(group);
          for (const f of files)
            if (!staged.has(f.sha256))
              staged.set(
                f.sha256,
                await targets
                  .get(blobKey(f.sha256))!
                  .stage(
                    blobKey(f.sha256),
                    new Response(f.data).body!,
                    f.data.length,
                  ),
              );
          this.store.db.transaction(() => {
            for (const blob of staged.values()) blob.commit();
            for (const f of files)
              this.corpus.received(
                runId,
                f.libraryId,
                f.metadataAfter,
                f.sha256,
              );
          });
        } finally {
          for (const blob of staged.values()) blob.dispose();
          for (const release of releases) release();
        }
        return { received: files.length, runId };
      }
      if (operation === "commit") {
        const runId = String(args.runId);
        const receipt = this.corpus.commit(
          runId,
          await readManifest(String(args.url)),
        );
        // A complete batch finishing after 20:00 becomes eligible immediately.
        await this.schedule();
        return finish(receipt);
      }
      return { error: "INVALID_CORPUS_OPERATION" };
    } catch (error) {
      const code = transferFailure(error, "CORPUS_TRANSFER_UNAVAILABLE");
      this.corpusRetention.pauseForQuota(code);
      try {
        record("failed", code);
      } catch {
        /* Quota failures must not hide the original error. */
      }
      return { error: code };
    } finally {
      if (previousAlarm !== this.corpusRetention.next()) await this.schedule();
    }
  }
}

export default {
  async fetch(
    request: Request,
    env: Env & CorpusR2GitHubEnvironment & PreviewEnvironment,
    ctx: ExecutionContext,
  ) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/ops/corpus-r2-batch") {
      const headers = { "Cache-Control": "no-store" };
      if (env.APP_ENV !== "production")
        return new Response(null, { status: 404, headers });
      if (request.method !== "POST")
        return new Response(null, {
          status: 405,
          headers: { ...headers, Allow: "POST" },
        });
      const run = await corpusR2WorkflowRun(request, env);
      if (!run) return new Response(null, { status: 401, headers });
      const index = Number(request.headers.get("x-cahier-r2-batch") ?? "1");
      if (
        !Number.isInteger(index) ||
        index < 1 ||
        index > CORPUS_R2_BATCHES_PER_RUN
      )
        return new Response(null, { status: 400, headers });
      try {
        return Response.json(await archive(env).corpusR2CopyBatch(run, index), {
          headers,
        });
      } catch (error) {
        return Response.json(
          {
            status: "paused",
            copied: 0,
            bytes: 0,
            reason: transferFailure(error, "CORPUS_R2_COPY_FAILED"),
          },
          { headers },
        );
      }
    }
    if (/^\/feed\.xml\/?$/.test(pathname))
      return new Response(null, {
        status: 410,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (env.APP_ENV === "preview") {
      try {
        previewOrigin(
          env.PUBLIC_APP_ORIGIN,
          undefined,
          env.CAHIER_PREVIEW_VERCEL_PROJECT_SLUG,
        );
      } catch {
        return new Response(null, { status: 503 });
      }
      if (!pathname.startsWith("/api/") || pathname.startsWith("/api/auth/"))
        return new Response(null, { status: 404 });
    } else {
      const connection = await connectionRoute(request, env, ctx).catch(
        quotaUnavailable,
      );
      if (connection) return connection;
    }
    if (pathname.startsWith("/api/")) {
      if (!env.CAHIER_ADMIN_TOKEN || !env.CAHIER_VIEWER_TOKEN)
        return Response.json(
          {
            error:
              "Les clés privées de l’application doivent être configurées.",
          },
          { status: 503 },
        );
      // Cloudflare supplies this network identity. Never trust caller-provided
      // X-Forwarded-For, X-Real-IP or the internal header across the DO bridge.
      const headers = new Headers(request.headers);
      const address = headers.get("cf-connecting-ip") || "";
      headers.set(
        "x-cahier-client-address",
        isIP(address) ? address : "unknown",
      );
      return archive(env)
        .fetch(new Request(request, { headers }))
        .catch(quotaUnavailable);
    }
    if (!["/connection.css", "/favicon.svg"].includes(pathname)) {
      const target = URL.parse(env.PUBLIC_APP_ORIGIN);
      if (!target || target.origin !== env.PUBLIC_APP_ORIGIN)
        return new Response(null, { status: 503 });
      target.pathname = pathname;
      target.search = new URL(request.url).search;
      return new Response(null, {
        status: 307,
        headers: { Location: target.href, "Cache-Control": "no-store" },
      });
    }
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "same-origin");
    response.headers.set("X-Frame-Options", "DENY");
    return response;
  },
  async scheduled(
    _event: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ) {
    if (env.APP_ENV !== "preview") ctx.waitUntil(archive(env).publishDue());
  },
} satisfies ExportedHandler<Env>;
