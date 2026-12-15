import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createCloud } from "../helpers/cloud.mjs";

const origin = "https://app.example.test";
const email = "admin@example.test";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "cloud-test-key",
  alg: "RS256",
  use: "sig",
};
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

for (const [provider, reader] of [
  ["github", false],
  ["google", false],
  ["google", true],
]) {
  test(`Cloudflare ${provider}: complete provider callback creates a ${reader ? "reader" : "admin"} session`, async (t) => {
    const issuer =
      provider === "github"
        ? "https://github.com/login/oauth"
        : "https://accounts.google.com";
    let authorization;
    let redirectStatus;
    const calls = [];
    const { mf, admin } = createCloud({
      oauth: {
        SECURE_COOKIES: "true",
        PUBLIC_APP_ORIGIN: origin,
        OAUTH_ADMIN_EMAIL: email,
        GITHUB_CLIENT_ID: "github-client",
        GITHUB_CLIENT_SECRET: "github-secret",
        GOOGLE_CLIENT_ID: "google-client",
        GOOGLE_CLIENT_SECRET: "google-secret",
      },
      outboundService: async (request) => {
        const url = new URL(request.url);
        calls.push(url.href);
        if (
          url.pathname.endsWith("/access_token") ||
          url.pathname === "/token"
        ) {
          if (redirectStatus)
            return Response.redirect(
              "https://attacker.example/collect",
              redirectStatus,
            );
          const body = new URLSearchParams(await request.text());
          assert.equal(body.get("client_id"), `${provider}-client`);
          assert.equal(body.get("client_secret"), `${provider}-secret`);
          assert.equal(
            body.get("redirect_uri"),
            `${origin}/api/auth/${provider}/callback`,
          );
          assert.equal(
            createHash("sha256")
              .update(body.get("code_verifier"))
              .digest("base64url"),
            authorization.searchParams.get("code_challenge"),
          );
          const payload = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({
            iss: issuer,
            aud: "google-client",
            sub: "12345",
            exp: Math.floor(Date.now() / 1000) + 300,
            iat: Math.floor(Date.now() / 1000),
            nonce: authorization.searchParams.get("nonce"),
            email: reader ? "reader@example.com" : email,
            email_verified: true,
          })}`;
          const signature = sign(
            "RSA-SHA256",
            Buffer.from(payload),
            keys.privateKey,
          ).toString("base64url");
          return Response.json({
            access_token: "test-access-token",
            token_type: "Bearer",
            expires_in: 300,
            ...(provider === "google"
              ? { id_token: `${payload}.${signature}` }
              : {}),
          });
        }
        if (url.href === "https://www.googleapis.com/oauth2/v3/certs")
          return Response.json({ keys: [jwk] });
        assert.equal(
          request.headers.get("authorization"),
          "Bearer test-access-token",
        );
        if (url.href === "https://api.github.com/user")
          return Response.json({ id: 12345 });
        if (url.href === "https://api.github.com/user/emails")
          return Response.json([{ email, verified: true }]);
        assert.fail(
          `Unexpected provider request: ${url.origin}${url.pathname}`,
        );
      },
    });
    t.after(() => mf.dispose());
    let readerId;
    if (reader) {
      const created = await mf.dispatchFetch(
        "http://localhost/api/admin/readers",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${admin}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ kind: "google", email: "reader@example.com" }),
        },
      );
      assert.equal(created.status, 201);
      readerId = (await created.json()).grant.id;
    }
    const get = (path, cookie) =>
      mf.dispatchFetch("http://localhost" + path, {
        redirect: "manual",
        headers: cookie ? { cookie } : {},
      });
    const start = await get(`/api/auth/${provider}/start`);
    assert.equal(start.status, 302);
    authorization = new URL(start.headers.get("location"));
    const cookie = start.headers.get("set-cookie").split(";")[0];
    const query = new URLSearchParams({
      state: authorization.searchParams.get("state"),
      code: "test-code",
      iss: issuer,
    });
    const callback = await get(
      `/api/auth/${provider}/callback?${query}`,
      cookie,
    );
    assert.equal(callback.status, 200, JSON.stringify({ calls }));
    assert.equal(callback.headers.get("location"), null);
    assert.match(callback.headers.get("cache-control"), /no-store/);
    assert.equal(callback.headers.get("referrer-policy"), "no-referrer");
    assert.match(
      callback.headers.get("content-security-policy"),
      /default-src 'none'/,
    );
    const html = await callback.text();
    assert.ok(html.includes(`content="0;url=${origin}/"`));
    assert.equal(html.includes("test-code"), false);
    assert.equal(html.includes("test-access-token"), false);
    const session = callback.headers
      .getSetCookie()
      .find((value) => value.startsWith("cahier_session="));
    assert.match(session, /HttpOnly.*Secure.*SameSite=Strict/);
    const access = await (
      await get("/api/access", session.split(";")[0])
    ).json();
    assert.equal(access.allowed, true);
    assert.equal(access.role, reader ? "reader" : "admin");
    assert.equal(
      (await get("/api/admin/status", session.split(";")[0])).status,
      reader ? 401 : 200,
    );
    for (const status of [301, 302, 303, 307, 308]) {
      redirectStatus = status;
      const retry = await get(`/api/auth/${provider}/start`);
      authorization = new URL(retry.headers.get("location"));
      query.set("state", authorization.searchParams.get("state"));
      const before = calls.length;
      const rejected = await get(
        `/api/auth/${provider}/callback?${query}`,
        retry.headers.get("set-cookie").split(";")[0],
      );
      assert.equal(
        rejected.headers.get("location"),
        origin + "/?auth_error=failed",
      );
      assert.equal(calls.length, before + 1);
      assert.equal(
        rejected.headers
          .getSetCookie()
          .some((value) => value.startsWith("cahier_session=")),
        false,
      );
    }
    if (reader) {
      await mf.dispatchFetch(`http://localhost/api/admin/readers/${readerId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${admin}` },
      });
      assert.equal(
        (await (await get("/api/access", session.split(";")[0])).json())
          .allowed,
        false,
      );
    }
  });
}
