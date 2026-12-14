import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { accountLoginConfig } from "../../server/account-login.ts";

export const origin = "https://app.example.test";
export const email = "admin@example.test";
export const token = "test-admin-token-".repeat(4);
export const config = accountLoginConfig({
  OAUTH_ADMIN_EMAIL: email,
  GITHUB_CLIENT_ID: "github-client",
  GITHUB_CLIENT_SECRET: "github-secret",
  GOOGLE_CLIENT_ID: "google-client",
  GOOGLE_CLIENT_SECRET: "google-secret",
});
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "test-key",
  alg: "RS256",
  use: "sig",
};
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
export async function fixture(t, options = {}) {
  const store = openStore(),
    sessions = new Map();
  const remote = {
    email,
    verified: true,
    id: 12345,
    claims: {},
    nonce: "",
    calls: [],
    ...options.remote,
  };
  const oauthFetch = async (input, init) => {
    const url = String(input);
    remote.calls.push(url);
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
    if (remote.fail) throw new Error("upstream error with sensitive details");
    if (url.endsWith("/access_token") || url.endsWith("/token")) {
      const body = new URLSearchParams(init.body);
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(
        body.get("client_secret"),
        url.includes("github") ? "github-secret" : "google-secret",
      );
      assert.equal(
        body.get("redirect_uri"),
        `${origin}/api/auth/${url.includes("github") ? "github" : "google"}/callback`,
      );
      assert.equal(
        createHash("sha256")
          .update(body.get("code_verifier"))
          .digest("base64url"),
        remote.challenge,
      );
      if (remote.badToken)
        return Response.json(
          { error: "invalid_grant", error_description: "sensitive details" },
          { status: 400 },
        );
      const payload = `${encode({ alg: "RS256", kid: "test-key" })}.${encode({
        iss: "https://accounts.google.com",
        aud: "google-client",
        sub: String(remote.id),
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nonce: remote.nonce,
        email: remote.email,
        email_verified: remote.verified,
        ...remote.claims,
      })}`;
      const signature = sign(
        "RSA-SHA256",
        Buffer.from(payload),
        keys.privateKey,
      ).toString("base64url");
      return Response.json({
        access_token: "upstream-access-token",
        token_type: "Bearer",
        expires_in: 300,
        ...(url.includes("google")
          ? {
              id_token: `${payload}.${remote.badSignature ? "A".repeat(signature.length) : signature}`,
            }
          : {}),
      });
    }
    if (url.endsWith("/certs")) return Response.json({ keys: [jwk] });
    assert.equal(init.headers.authorization, "Bearer upstream-access-token");
    if (url.endsWith("/emails"))
      return Response.json(
        remote.malformedEmails
          ? {}
          : [{ email: remote.email, verified: remote.verified }],
        { status: remote.deniedApi ? 403 : 200 },
      );
    if (url.endsWith("/user")) return Response.json({ id: remote.id });
    assert.fail(`Unexpected endpoint ${url}`);
  };
  const servers = [];
  async function serve() {
    const server = createApp({
      store,
      token,
      accountLogin: config,
      publicOrigin: origin,
      sessionStore: sessions,
      secureCookies: true,
      oauthFetch,
      ...options.app,
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  }
  let base = await serve();
  t.after(() => {
    for (const server of servers) server.close();
    store.close();
  });
  const get = (path, cookie) =>
    fetch(base + path, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
    });
  async function start(provider = "github") {
    const response = await get(`/api/auth/${provider}/start`);
    assert.equal(response.status, 302);
    assert.match(
      response.headers.get("set-cookie"),
      /HttpOnly.*Secure.*SameSite=Lax/,
    );
    const url = new URL(response.headers.get("location"));
    remote.nonce = url.searchParams.get("nonce");
    remote.challenge = url.searchParams.get("code_challenge");
    assert.equal(
      url.searchParams.get("redirect_uri"),
      `${origin}/api/auth/${provider}/callback`,
    );
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(
      url.searchParams.get("scope"),
      provider === "github" ? "read:user user:email" : "openid email",
    );
    assert.equal(url.searchParams.has("client_secret"), false);
    return {
      provider,
      state: url.searchParams.get("state"),
      cookie: response.headers.get("set-cookie").split(";")[0],
    };
  }
  const callback = ({ provider, state, cookie }, query = "code=test-code") =>
    get(`/api/auth/${provider}/callback?state=${state}&${query}`, cookie);
  return {
    store,
    sessions,
    remote,
    get,
    start,
    callback,
    restart: async () => {
      base = await serve();
    },
  };
}
