import type { Express, Request, Response } from "express";
import type { Database } from "./database.ts";
import { createHash, randomBytes } from "node:crypto";
import * as oauth from "oauth4webapi";
import { SITE_MONOGRAM, SITE_NAME } from "../shared/branding.ts";
import { oauthState } from "./oauth-state.ts";
import { requestLimit } from "./login-limit.ts";
import type { ReaderAccess } from "./reader-access.ts";

type Provider = "github" | "google";
type Credentials = { clientId: string; clientSecret: string };
export type AccountLogin = {
  email: string;
  providers: Partial<Record<Provider, Credentials>>;
};
export type AccountEnvironment = {
  OAUTH_ADMIN_EMAIL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};
export function accountLoginConfig(
  env: AccountEnvironment,
): AccountLogin | undefined {
  const providers: AccountLogin["providers"] = {};
  for (const name of ["github", "google"] as const) {
    const prefix = name === "github" ? "GITHUB" : "GOOGLE";
    const clientId = env[`${prefix}_CLIENT_ID`]?.trim();
    const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim();
    if (Boolean(clientId) !== Boolean(clientSecret))
      throw new Error(`Configuration OAuth ${name} incomplète.`);
    if (clientId && clientSecret) providers[name] = { clientId, clientSecret };
  }
  if (!Object.keys(providers).length) return;
  const email = env.OAUTH_ADMIN_EMAIL?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("OAUTH_ADMIN_EMAIL doit désigner le compte autorisé.");
  return { email, providers };
}

const servers: Record<Provider, oauth.AuthorizationServer> = {
  github: {
    issuer: "https://github.com/login/oauth",
    authorization_endpoint: "https://github.com/login/oauth/authorize",
    token_endpoint: "https://github.com/login/oauth/access_token",
  },
  google: {
    issuer: "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
  },
};
const endpoints = new Set([
  servers.github.token_endpoint,
  servers.google.token_endpoint,
  servers.google.jwks_uri,
  "https://api.github.com/user",
  "https://api.github.com/user/emails",
]);
// Lookup digests cover random browser bindings and OAuth replay identifiers.
// Keep their representation compatible with states created before an upgrade.
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const requestCookie = (req: Request, name: string) =>
  req.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
type LoginState = {
  provider: Provider;
  verifier: string;
  nonce: string;
  binding: string;
  expires: number;
};

export function mountAccountLogin(
  app: Express,
  {
    db,
    config,
    publicOrigin,
    siteName = SITE_NAME,
    clientAddress,
    issueSession,
    readers,
    stateSecret,
    request = fetch,
  }: {
    db: Database;
    config?: AccountLogin;
    publicOrigin?: string;
    siteName?: string;
    clientAddress: (request: Request) => string;
    issueSession: (req: Request, res: Response, grantId?: string) => void;
    readers: ReaderAccess;
    stateSecret: string;
    request?: typeof fetch;
  },
) {
  if (!config) return;
  if (
    !publicOrigin ||
    !/^https:\/\//.test(publicOrigin) ||
    new URL(publicOrigin).origin !== publicOrigin
  )
    throw new Error(
      "PUBLIC_APP_ORIGIN doit être une origine HTTPS pour OAuth.",
    );
  const origin = publicOrigin;
  const htmlSiteName = siteName.replace(
    /[&<>"']/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
  const sealed = oauthState(stateSecret);
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT NOT NULL,
    nonce TEXT NOT NULL, binding TEXT NOT NULL, expires INTEGER NOT NULL
  ); CREATE TABLE IF NOT EXISTS oauth_accounts (
    provider TEXT PRIMARY KEY, subject TEXT NOT NULL, email TEXT NOT NULL
  );`);
  db.exec(
    "CREATE TABLE IF NOT EXISTS oauth_consumed_states (state TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  );
  const windowMs = 60_000;
  const stateMs = 600_000;
  // Several visitors can share one address. Callbacks without a valid state use
  // their own quota, so they cannot block a login that is under way.
  const allowInvalidCallback = requestLimit(12, windowMs);
  // A valid state costs one login start. Bound its calls to the provider, then
  // the total for an address, far above what real logins need.
  const allowStateExchange = requestLimit(3, stateMs);
  const allowExchange = requestLimit(300, windowMs);
  const tooManyAttempts = (res: Response) =>
    res
      .set("Retry-After", String(windowMs / 1000))
      .status(429)
      .json({
        error: "Trop de tentatives de connexion. Réessayez plus tard.",
      });
  const cookiePath = "/api/auth";
  const safeFetch: typeof fetch = async (input, options) => {
    if (!endpoints.has(String(input)))
      throw new Error("Endpoint OAuth refusé.");
    // Workers supports only "follow" and "manual". Reject redirects explicitly
    // so provider credentials can never be forwarded to another endpoint.
    const response = await request(input, {
      ...options,
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status >= 300 && response.status < 400)
      throw new Error("Redirection OAuth refusée.");
    return response;
  };
  const network = { [oauth.customFetch]: safeFetch };
  const credentials = (name: string) =>
    (name === "github" || name === "google") && config.providers[name];

  app.get("/api/auth/:provider/start", (req, res) => {
    const name = String(req.params.provider);
    const credential = credentials(name);
    if (!credential)
      return res.status(404).json({ error: "Connexion indisponible." });
    const provider = name as Provider;
    const verifier = oauth.generateRandomCodeVerifier();
    const nonce = oauth.generateRandomNonce(),
      binding = randomBytes(32).toString("hex");
    // The sealed state lets the backend verify the callback without a database
    // write at login start. The PKCE verifier remains encrypted from providers.
    const state = sealed.seal({
      provider,
      verifier,
      nonce,
      binding: hash(binding),
      expires: Date.now() + stateMs,
    });
    res.cookie("cahier_oauth", binding, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: cookiePath,
      maxAge: stateMs,
    });
    // The challenge calculation is asynchronous; Express propagates rejections.
    return oauth.calculatePKCECodeChallenge(verifier).then((challenge) => {
      const url = new URL(servers[provider].authorization_endpoint!);
      url.search = new URLSearchParams({
        client_id: credential.clientId,
        redirect_uri: `${origin}/api/auth/${provider}/callback`,
        response_type: "code",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: provider === "github" ? "read:user user:email" : "openid email",
        ...(provider === "google"
          ? { nonce, prompt: "select_account" }
          : { allow_signup: "false" }),
      }).toString();
      res.redirect(url.href);
    });
  });

  const clearBinding = (res: Response) =>
    res.clearCookie("cahier_oauth", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: cookiePath,
    });
  // Never reflect authorization codes, tokens or upstream error bodies.
  const loginFailed = (res: Response) => {
    clearBinding(res);
    res.redirect(`${origin}/?auth_error=failed`);
  };
  // Checks the state and the browser cookie without calling the provider.
  const openLogin = (req: Request) => {
    const name = String(req.params.provider),
      credential = credentials(name);
    if (!credential) throw new Error("Provider indisponible.");
    const provider = name as Provider;
    const url = new URL(req.originalUrl, origin),
      state = url.searchParams.get("state");
    const binding = requestCookie(req, "cahier_oauth");
    if (!state || state.length > 1024 || !binding)
      throw new Error("Session OAuth absente.");
    const capsule = state.startsWith("v1.");
    // Unlike a sealed state, a legacy one needs a database read: stop before it
    // once the quota is used.
    if (
      !capsule &&
      !allowInvalidCallback(clientAddress(req), Date.now(), { count: false })
    )
      throw new Error("Session OAuth invalide.");
    const saved = capsule
      ? sealed.open(state)
      : // Keep in-flight legacy states valid across an upgrade.
        db
          .prepare<LoginState>("SELECT * FROM oauth_states WHERE state = ?")
          .get(hash(state));
    if (
      !saved ||
      saved.expires <= Date.now() ||
      saved.provider !== provider ||
      saved.binding !== hash(binding) ||
      db
        .prepare("SELECT 1 FROM oauth_consumed_states WHERE state=?")
        .get(hash(state))
    )
      throw new Error("Session OAuth invalide.");
    return { provider, credential, url, state, saved };
  };

  app.get("/api/auth/:provider/callback", async (req, res) => {
    const address = clientAddress(req);
    let login: ReturnType<typeof openLogin>;
    try {
      login = openLogin(req);
    } catch {
      return allowInvalidCallback(address)
        ? loginFailed(res)
        : tooManyAttempts(res);
    }
    const { provider, credential, url, state, saved } = login;
    const as = servers[provider],
      client = { client_id: credential.clientId };
    let params: URLSearchParams;
    try {
      params = oauth.validateAuthResponse(as, client, url, state);
      const [code, ...others] = params.getAll("code");
      if (!code || others.length) throw new Error("Code OAuth absent.");
    } catch {
      return loginFailed(res);
    }
    // Count provider calls only. A full address leaves the state usable later;
    // a used state leaves the address quota to other logins.
    if (!allowExchange(address, Date.now(), { count: false }))
      return tooManyAttempts(res);
    if (!allowStateExchange(hash(state))) return loginFailed(res);
    allowExchange(address);
    try {
      db.prepare("DELETE FROM oauth_states WHERE state = ?").run(hash(state));
      const response = await oauth.authorizationCodeGrantRequest(
        as,
        client,
        oauth.ClientSecretPost(credential.clientSecret),
        params,
        `${origin}/api/auth/${provider}/callback`,
        saved.verifier,
        { ...network, headers: { accept: "application/json" } },
      );
      const tokens = await oauth.processAuthorizationCodeResponse(
        as,
        client,
        response,
        provider === "google"
          ? { expectedNonce: saved.nonce, requireIdToken: true }
          : undefined,
      );
      let subject: string;
      let googleEmail = "";
      if (provider === "google") {
        await oauth.validateApplicationLevelSignature(as, response, network);
        const claims = oauth.getValidatedIdTokenClaims(tokens)!;
        if (
          claims.email_verified !== true ||
          !claims.sub ||
          typeof claims.email !== "string"
        )
          throw new Error("Compte non autorisé.");
        subject = claims.sub;
        googleEmail = claims.email.toLowerCase();
      } else {
        const headers = {
          authorization: `Bearer ${tokens.access_token}`,
          accept: "application/vnd.github+json",
          "user-agent": "CahierDeCorpus-AccountLogin/1.0",
          "x-github-api-version": "2022-11-28",
        };
        const userResponse = await safeFetch("https://api.github.com/user", {
          headers,
        });
        const emailsResponse = await safeFetch(
          "https://api.github.com/user/emails",
          { headers },
        );
        if (!userResponse.ok || !emailsResponse.ok)
          throw new Error("Compte indisponible.");
        const user = (await userResponse.json()) as { id?: number };
        const emails = (await emailsResponse.json()) as {
          email: string;
          verified: boolean;
        }[];
        if (
          !Number.isSafeInteger(user.id) ||
          user.id! <= 0 ||
          !Array.isArray(emails) ||
          !emails.some(
            (item) =>
              item.verified === true &&
              typeof item.email === "string" &&
              item.email.toLowerCase() === config.email,
          )
        )
          throw new Error("Compte non autorisé.");
        subject = String(user.id);
      }
      let grantId: string | undefined;
      if (provider === "google" && googleEmail !== config.email) {
        grantId = readers.google(googleEmail, subject);
      } else
        db.transaction(() => {
          // Existing administrator identity stays pinned independently of reader accounts.
          const account = db
            .prepare<{ subject: string }>(
              "SELECT subject FROM oauth_accounts WHERE provider = ?",
            )
            .get(provider);
          if (account && account.subject !== subject)
            throw new Error("Identité différente.");
          if (!account)
            db.prepare("INSERT INTO oauth_accounts VALUES (?, ?, ?)").run(
              provider,
              subject,
              config.email,
            );
        });
      // Allocate replay protection only after the provider and account are
      // authenticated. Invalid anonymous callbacks cannot fill this table.
      db.transaction(() => {
        const now = Date.now();
        db.prepare("DELETE FROM oauth_states WHERE expires <= ?").run(now);
        db.prepare("DELETE FROM oauth_consumed_states WHERE expires <= ?").run(
          now,
        );
        db.prepare("INSERT INTO oauth_consumed_states VALUES (?,?)").run(
          hash(state),
          saved.expires,
        );
      });
      clearBinding(res);
      issueSession(req, res, grantId);
      // A 302 keeps the provider's cross-site redirect chain: browsers can
      // withhold the new SameSite=Strict cookie from the first SSR request.
      // Commit a same-origin document, then start a fresh navigation. Keeping
      // this bridge script-free also works when JavaScript is disabled.
      res.set({
        "Content-Security-Policy":
          "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
      });
      res.type("html").send(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${origin}/">
<title>Connexion — ${htmlSiteName}</title><link rel="stylesheet" href="/connection.css"></head>
<body class="connection-return"><main class="connection-card" aria-labelledby="connection-title">
<p class="connection-brand"><span aria-hidden="true">${SITE_MONOGRAM}</span> ${htmlSiteName}</p>
<p class="connection-confirmation">Connexion validée</p>
<h1 id="connection-title">Ouverture du carnet…</h1>
<p role="status" class="connection-progress"><span aria-hidden="true"></span>Vous allez accéder à vos archives.</p>
<a class="connection-fallback" href="${origin}/" rel="noreferrer">Accéder au carnet</a></main></body></html>`);
    } catch {
      loginFailed(res);
    }
  });
}
