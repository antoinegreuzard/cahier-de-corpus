import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { saveOneDriveToken } from "../server/corpus-sources/credentials.ts";
import {
  exchangeOneDriveToken,
  oneDriveAuthority,
  oneDriveReadScopes,
} from "../server/corpus-sources/onedrive.ts";
import {
  CorpusSourceError,
  requireSource,
} from "../server/corpus-sources/source.ts";

const oneDriveCallback = "http://localhost:8765/callback";

export function oneDriveAuthorization(options: {
  clientId: string;
  clientSecret: string;
  refreshTokenFile: string;
  tenant?: string;
  fetcher?: typeof fetch;
}) {
  const {
    clientId,
    clientSecret,
    refreshTokenFile,
    tenant = "common",
    fetcher = fetch,
  } = options;
  const callback = new URL(oneDriveCallback);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${oneDriveAuthority(tenant)}/authorize`);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: callback.href,
    scope: oneDriveReadScopes,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  let used = false;
  function accepts(result: URL) {
    const suppliedState = result.searchParams.getAll("state");
    return (
      result.origin === callback.origin &&
      result.pathname === callback.pathname &&
      suppliedState.length === 1 &&
      suppliedState[0] === state
    );
  }
  return {
    callback,
    authorize,
    accepts,
    async complete(result: URL) {
      requireSource(
        accepts(result) && !used,
        "CORPUS_ONEDRIVE_INVALID_CALLBACK",
      );
      used = true;
      const code = result.searchParams.getAll("code");
      requireSource(
        !result.searchParams.has("error") && code.length === 1 && code[0],
        "CORPUS_ONEDRIVE_AUTHORIZATION_DENIED",
      );
      const token = await exchangeOneDriveToken(
        tenant,
        new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "authorization_code",
          redirect_uri: callback.href,
          scope: oneDriveReadScopes,
          code: code[0],
          code_verifier: verifier,
        }),
        fetcher,
      );
      requireSource(token.refresh_token, "CORPUS_ONEDRIVE_NO_REFRESH_TOKEN");
      await saveOneDriveToken(refreshTokenFile, token.refresh_token);
    },
  };
}

async function main() {
  function required(name: string) {
    const value = process.env[name];
    requireSource(value, `CORPUS_SOURCE_MISSING_${name}`);
    return value;
  }
  const clientId = required("CORPUS_ONEDRIVE_CLIENT_ID");
  const secretFile = required("CORPUS_ONEDRIVE_CLIENT_SECRET_FILE");
  const refreshTokenFile = required("CORPUS_ONEDRIVE_REFRESH_TOKEN_FILE");
  requireSource(
    resolve(secretFile) !== resolve(refreshTokenFile),
    "CORPUS_SOURCE_INVALID_ONEDRIVE_TOKEN_FILE",
  );
  const clientSecret = await readFile(secretFile, "utf8")
    .then((contents) => contents.trim())
    .catch(() => undefined);
  requireSource(clientSecret, "CORPUS_SOURCE_AUTH_FAILED");
  const auth = oneDriveAuthorization({
    clientId,
    clientSecret,
    refreshTokenFile,
    tenant: process.env.CORPUS_ONEDRIVE_TENANT,
  });
  await new Promise<void>((complete, fail) => {
    let handling = false;
    const timeout = setTimeout(
      () => {
        server.close();
        fail(new CorpusSourceError("CORPUS_ONEDRIVE_AUTHORIZATION_TIMEOUT"));
      },
      10 * 60 * 1000,
    );
    const server = createServer((request, response) => {
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Referrer-Policy", "no-referrer");
      if (
        request.method !== "GET" ||
        request.headers.host !== auth.callback.host ||
        !request.url?.startsWith(auth.callback.pathname + "?")
      ) {
        response.writeHead(404).end();
        return;
      }
      const result = new URL(auth.callback.origin + request.url);
      if (!auth.accepts(result)) {
        response.writeHead(400).end("Retour d’autorisation non reconnu.");
        return;
      }
      if (handling) {
        response.writeHead(409).end("Retour d’autorisation déjà reçu.");
        return;
      }
      handling = true;
      clearTimeout(timeout);
      server.close();
      void auth.complete(result).then(
        () => {
          response.end("Autorisation enregistrée. Fermez cet onglet.");
          complete();
        },
        (error: unknown) => {
          response
            .writeHead(400)
            .end("Autorisation impossible. Consultez le terminal.");
          fail(error);
        },
      );
    });
    server.once("error", () => {
      clearTimeout(timeout);
      fail(new CorpusSourceError("CORPUS_ONEDRIVE_CALLBACK_UNAVAILABLE"));
    });
    server.listen(Number(auth.callback.port), "127.0.0.1", () => {
      console.log("Ouvrez ce lien dans le navigateur de cette machine.");
      console.log(auth.authorize.href);
    });
  });
  console.log(
    "L’autorisation OneDrive a été enregistrée dans le fichier privé.",
  );
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    console.error(
      error instanceof CorpusSourceError
        ? error.message
        : "Autorisation OneDrive impossible.",
    );
    process.exitCode = 1;
  });
