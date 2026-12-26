import { createHash } from "node:crypto";
import {
  OAuthAuthorizationServer,
  OAuthResourceServer,
  AuthorizationError,
  CimdFetchError,
  insufficientScope,
} from "@cloudflare/workers-oauth-provider";
import { configuredBackendOrigin } from "../shared/backend.ts";
import { configuredSiteName } from "../shared/branding.ts";
import { previousInstallationNamespace } from "../shared/installation-names.ts";
import { handleMcp } from "./mcp.ts";
import { archive } from "./archive.ts";
import { connectionClient, connectionOrigins } from "./connection-clients.ts";
import {
  INVENTORY,
  readUploadTicket,
  UPLOAD_PATH,
  uploadInstructions,
  uploadLot,
} from "./upload-ticket.ts";
import { z } from "zod";
import {
  CORPUS_MANIFEST_LIMIT,
  CORPUS_UPLOAD_LIMIT,
} from "../server/corpus.ts";

export { archive };

type WorkEnv = Env & {
  OAUTH_KV: KVNamespace;
  CAHIER_BACKEND_URL: string;
  CAHIER_PREVIOUS_NAMESPACE?: string;
};
const AUTHORIZE_PATH = "/api/connect/authorize";
const scopeLabels = new Map([
  ["cahier.sync", "Transfert des documents configurés"],
  ["cahier.corpus", "Transfert du corpus complet"],
  ["offline_access", "Renouvellement de l’accès"],
]);
function connectionScopes(scopes: readonly string[], previous?: string) {
  return scopes.map((scope) =>
    previous && (scope === `${previous}.sync` || scope === `${previous}.corpus`)
      ? `cahier${scope.slice(previous.length)}`
      : scope,
  );
}
export type ConnectionIdentity = { userId: string; epoch: string };
// Bump this whenever an existing OAuth scope gains materially broader powers.
// Tokens retain their original props across refreshes, so the resource-server
// epoch check forces administrators through the updated consent page.
const CONNECTION_CAPABILITY_VERSION = "2";
export function connectionEpoch(env: Env) {
  return createHash("sha256")
    .update(`oauth-connection:${CONNECTION_CAPABILITY_VERSION}\0`)
    .update(env.CAHIER_ADMIN_TOKEN)
    .update("\0")
    .update(env.CAHIER_VIEWER_TOKEN)
    .digest("hex");
}
const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function connectionPage(
  name: string,
  body: string,
  headers = new Headers(),
  status = 200,
) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'self'; form-action 'self' ${connectionOrigins.join(" ")}; base-uri 'none'; frame-ancestors 'none'`,
  );
  // Chromium sends Origin: null on form navigation under no-referrer. Keep
  // same-origin POST validation while hiding the authorization URL cross-site.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion · ${escape(name)}</title><link rel="stylesheet" href="/connection.css"><main><p>${escape(name)}</p>${body}</main></html>`,
    { status, headers },
  );
}
function authServer(env: WorkEnv, issuer: string, resource: string) {
  const previous = previousInstallationNamespace(env.CAHIER_PREVIOUS_NAMESPACE);
  return new OAuthAuthorizationServer<WorkEnv>({
    issuer,
    resources: [resource],
    defaultResource: resource,
    authorizeEndpoint: `${env.PUBLIC_APP_ORIGIN}${AUTHORIZE_PATH}`,
    tokenEndpoint: "/api/connect/token",
    scopesSupported: [
      "cahier.sync",
      "cahier.corpus",
      "offline_access",
      ...(previous ? [`${previous}.sync`, `${previous}.corpus`] : []),
    ],
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 3600,
    refreshTokenTTL: 90 * 24 * 3600,
    // The library otherwise logs protocol errors. Do not log authorization input.
    onError: () => undefined,
  });
}
async function boundedBody(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
) {
  const reader = body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) return null;
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
  }
  return Buffer.concat(chunks);
}
async function receiveUpload(request: Request, env: WorkEnv, id: string) {
  const reply = (body: Record<string, unknown>, status: number) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "PUT")
    return new Response(null, { status: 405, headers: { Allow: "PUT" } });
  const ticket = readUploadTicket(env, request.headers.get("authorization"));
  if (!ticket || ticket.userId !== (await archive(env).connectionUserId()))
    return reply({ error: "UPLOAD_TICKET_INVALID" }, 401);
  if (id === INVENTORY && ticket.runId === INVENTORY) {
    let lot: unknown;
    try {
      const body = await boundedBody(request.body, CORPUS_MANIFEST_LIMIT);
      if (!body) return reply({ error: "INVENTORY_TOO_LARGE" }, 413);
      lot = z.object(uploadLot(20000)).parse(JSON.parse(body.toString("utf8")));
    } catch {
      return reply({ error: "INVALID_CORPUS_UPLOAD" }, 400);
    }
    const result = (await archive(env).corpusOperation("upload-begin", {
      lot,
    })) as Record<string, unknown>;
    return "error" in result
      ? reply(result, 422)
      : reply(uploadInstructions(env, ticket.userId, result), 200);
  }
  if (!/^libfile_[a-zA-Z0-9]+$/.test(id) || !request.body)
    return reply({ error: "INVALID_CORPUS_UPLOAD" }, 400);
  if (Number(request.headers.get("content-length")) > CORPUS_UPLOAD_LIMIT)
    return reply({ error: "FILE_SIZE_MISMATCH" }, 413);
  // The archive checks the exact size and digest while streaming.
  const result = (await archive(env).corpusOperation("upload", {
    runId: ticket.runId,
    libraryId: id,
    body: request.body,
  })) as Record<string, unknown>;
  return reply(result, "error" in result ? 422 : 200);
}
export async function connectionRoute(
  request: Request,
  bindings: Env & {
    OAUTH_KV?: KVNamespace;
    CAHIER_BACKEND_URL?: string;
    CAHIER_CORPUS_FOLDER_ID?: string;
    CAHIER_PREVIOUS_NAMESPACE?: string;
    NEXT_PUBLIC_CAHIER_NAME?: string;
  },
  ctx: ExecutionContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    !url.pathname.startsWith("/api/connect/") &&
    !url.pathname.startsWith("/api/mcp") &&
    !url.pathname.startsWith("/.well-known/oauth-")
  )
    return null;
  if (
    !bindings.OAUTH_KV ||
    !bindings.CAHIER_BACKEND_URL ||
    !/^[a-f0-9]{32}$/.test(bindings.CAHIER_CORPUS_FOLDER_ID || "")
  )
    return new Response(null, { status: 404 });
  let issuer: string;
  try {
    issuer = configuredBackendOrigin({
      CAHIER_BACKEND_URL: bindings.CAHIER_BACKEND_URL,
    });
  } catch {
    return new Response(null, { status: 503 });
  }
  const env = {
    ...bindings,
    OAUTH_KV: bindings.OAUTH_KV,
    CAHIER_BACKEND_URL: issuer,
  };
  if (url.pathname.startsWith(UPLOAD_PATH))
    return receiveUpload(request, env, url.pathname.slice(UPLOAD_PATH.length));
  const resourceUrl = `${issuer}/api/mcp`;
  const name = configuredSiteName(bindings.NEXT_PUBLIC_CAHIER_NAME);
  const previous = previousInstallationNamespace(
    bindings.CAHIER_PREVIOUS_NAMESPACE,
  );
  const as = authServer(env, issuer, resourceUrl);
  if (url.pathname === AUTHORIZE_PATH) {
    const page = (body: string, headers?: Headers, status?: number) =>
      connectionPage(name, body, headers, status);
    const oauth = as.getOAuthApi(env);
    // Vercel forwards /api to the Worker. Use the configured application origin,
    // never a client-supplied Host/X-Forwarded-Host, for the advertised endpoint.
    const canonical = new Request(
      `${env.PUBLIC_APP_ORIGIN}${url.pathname}${url.search}`,
      request,
    );
    try {
      if (!["GET", "POST"].includes(request.method))
        return new Response(null, { status: 405 });
      const identity = await archive(env).connectionIdentity(
        request.headers.get("cookie") || "",
      );
      if (request.method === "GET") {
        const client = connectionClient(url.searchParams.get("client_id"));
        if (!client)
          return page("<h1>Application non autorisée</h1>", undefined, 400);
        const parsed = await oauth.parseAuthRequest(canonical);
        // Form-navigation CSP also checks the final OAuth redirect. Only the
        // client's own hosted callback origin is supported by this connector.
        if (new URL(parsed.redirectUri).origin !== client.origin)
          return page(
            "<h1>Adresse de retour non autorisée</h1>",
            undefined,
            400,
          );
        const scopes = connectionScopes(parsed.scope, previous);
        if (!scopes.includes("cahier.sync"))
          return page(
            "<h1>Autorisation de transfert requise</h1>",
            undefined,
            400,
          );
        if (!identity)
          return page(
            `<h1>Connecter ${client.label} à ${escape(name)}</h1><p>Ouvrez le site et connectez-vous avec votre compte administrateur. Revenez ensuite ici pour reprendre.</p><p><a target="_blank" rel="noopener" href="${escape(env.PUBLIC_APP_ORIGIN)}">Ouvrir ${escape(name)}</a></p><a href="${escape(canonical.url)}">Reprendre la connexion</a>`,
          );
        const details = await oauth.describeConsent(parsed);
        const consent = await oauth.beginConsent(parsed);
        const accessDescription = !scopes.includes("cahier.corpus")
          ? "Accès administrateur limité aux quatre documents configurés : consulter leur état, vérifier un export de la Bibliothèque et préparer les nouvelles versions pour la publication habituelle."
          : client.app === "claude"
            ? "Consulter la liste des fichiers du corpus, en ajouter, en mettre à jour ou en retirer, conserver leur historique et préparer leur publication à 20 h Paris ou après la fin de l’envoi en cas de retard."
            : "Accès au dossier de la Bibliothèque configuré et à tous ses sous-dossiers : transférer les originaux, conserver leur historique et préparer une publication complète à 20 h Paris ou après la fin du transfert en cas de retard.";
        const permissions = connectionScopes(details.scope, previous).map(
          (scope) => escape(scopeLabels.get(scope) || scope),
        );
        return page(
          `<h1>Autoriser ${escape(details.clientName)} ?</h1><p>Application de <strong>${escape(details.clientDomain || "")}</strong>. Retour vers <strong>${escape(details.redirectHost)}</strong>.</p><p>${escape(accessDescription)}</p><p>Autorisations demandées. ${permissions.join(", ")}. Un jeton de renouvellement inutilisé expire après 90 jours.</p><form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}"><button name="decision" value="approve">Autoriser</button><button name="decision" value="deny">Refuser</button></form>`,
          consent.headers,
        );
      }
      if (!identity)
        return page("<h1>Session administrateur requise</h1>", undefined, 401);
      if (request.headers.get("origin") !== env.PUBLIC_APP_ORIGIN)
        return page("<h1>Origine refusée</h1>", undefined, 403);
      if (Number(request.headers.get("content-length")) > 16384)
        return new Response(null, { status: 413 });
      const body = await boundedBody(canonical.body, 16384);
      if (!body) return new Response(null, { status: 413 });
      const form = new URLSearchParams(body.toString("utf8"));
      const handle = form.get("handle") || "";
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(canonical, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(canonical, handle);
      const client = connectionClient(approved.request.clientId);
      if (
        !client ||
        !connectionScopes(approved.request.scope, previous).includes(
          "cahier.sync",
        )
      )
        return page("<h1>Application non autorisée</h1>", undefined, 400);
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: identity.userId,
        metadata: { label: `${client.label} · ${name}` },
        scope: approved.request.scope,
        props: identity,
      });
      approved.headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    } catch (error) {
      if (
        error instanceof AuthorizationError ||
        error instanceof CimdFetchError
      )
        return page(
          "<h1>Connexion refusée ou expirée</h1><p>Recommencez la connexion depuis votre application.</p>",
          undefined,
          400,
        );
      return page(
        "<h1>Connexion momentanément indisponible</h1>",
        undefined,
        503,
      );
    }
  }
  if (
    url.pathname.startsWith("/api/mcp") ||
    url.pathname.startsWith("/.well-known/oauth-protected-resource")
  ) {
    const resource = new OAuthResourceServer<WorkEnv, ConnectionIdentity>({
      resourceMetadata: {
        resource: resourceUrl,
        authorization_servers: [issuer],
        resource_name: `${name} · Bibliothèque`,
      },
      requiredScopes: ["cahier.sync"],
      validateToken: (env) => async (resource, token) => {
        const valid = await as.validateToken<ConnectionIdentity>(
          resource,
          token,
          env,
        );
        if (
          !valid ||
          !connectionClient(valid.clientId) ||
          valid.props?.epoch !== connectionEpoch(env) ||
          valid.props.userId !== (await archive(env).connectionUserId())
        )
          return null;
        return { ...valid, scope: connectionScopes(valid.scope, previous) };
      },
      handler: {
        fetch(request, env, context) {
          if (!context.auth.scope.includes("cahier.sync"))
            return insufficientScope(context.auth, ["cahier.sync"]);
          return handleMcp(
            request,
            env,
            connectionClient(context.auth.clientId)!,
            context.props,
            context.auth.scope,
            name,
          );
        },
      },
    });
    const response = await resource.fetch(request, env, ctx);
    if (
      response.ok &&
      request.method === "GET" &&
      url.pathname.startsWith("/.well-known/oauth-protected-resource")
    ) {
      // Provider 1.2 treats configured scopes_supported as requiredScopes.
      // Advertise the optional corpus scope without requiring it for old tools.
      const metadata = (await response.json()) as Record<string, unknown>;
      return Response.json({
        ...metadata,
        scopes_supported: ["cahier.sync", "cahier.corpus"],
      });
    }
    return response;
  }
  return as.fetch(request, env, ctx);
}
