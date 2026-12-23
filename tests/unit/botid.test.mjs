import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  signBotIdProof,
  verifyBotIdProof,
  BOTID_PROOF_HEADER,
} from "../../shared/botid-proof.ts";
import { keyLogin } from "../../lib/key-login.ts";
import {
  RELAY_CLIENT_ADDRESS_HEADER,
  RELAY_CLIENT_SIGNATURE_HEADER,
  relayIdentity,
} from "../../shared/relay-identity.ts";

const secret = randomBytes(32).toString("hex");
const now = 1793460000000;
const path = "/api/session";
const token = "fictitious-key";
const settings = { enabled: true, secret, backend: "https://test.workers.dev" };
const human = async () => ({ isBot: false, isHuman: true });
function request(body = JSON.stringify({ token }), headers = {}) {
  return new Request("https://test.vercel.app/auth/key", {
    method: "POST",
    body,
    headers: {
      origin: "https://test.vercel.app",
      "content-type": "application/json",
      ...headers,
    },
  });
}
test("BotID proof is bound to key, endpoint, secret and short validity", () => {
  const proof = signBotIdProof(secret, path, token, now);
  assert.equal(verifyBotIdProof(secret, path, token, proof, now), true);
  assert.equal(
    verifyBotIdProof(secret, path, token, proof, now + 30_000),
    true,
  );
  for (const args of [
    [secret, path, token, proof, now + 30_001],
    [secret, path, token, proof, now - 5001],
    [secret, path, "another-key", proof, now],
    [secret, "/api/admin/session", token, proof, now],
    [randomBytes(32).toString("hex"), path, token, proof, now],
    ["invalid", path, token, proof, now],
    [secret, path, null, proof, now],
    [secret, path, token, undefined, now],
    [secret, path, token, "forged", now],
    [secret, path, token, proof + ".extra", now],
  ])
    assert.equal(verifyBotIdProof(...args), false);
  assert.throws(() => signBotIdProof("invalid", path, token));
});

test("an installation can validate a short-lived proof from its previous relay", () => {
  const digest = createHash("sha256").update(token).digest("hex");
  const signature = createHmac("sha256", Buffer.from(secret, "hex"))
    .update(
      JSON.stringify(["ancien-botid-v1", "POST", path, digest, String(now)]),
    )
    .digest("hex");
  const proof = `${now}.${signature}`;
  assert.equal(verifyBotIdProof(secret, path, token, proof, now), false);
  assert.equal(
    verifyBotIdProof(secret, path, token, proof, now, "ancien"),
    true,
  );
  assert.equal(
    verifyBotIdProof(secret, path, token, proof, now + 30_001, "ancien"),
    false,
  );
});

test("BotID relay signs only a verified submission and preserves session cookies without leaking proof", async () => {
  let checks = 0;
  const identity = relayIdentity("192.0.2.15", secret);
  const response = await keyLogin(
    request(undefined, {
      cookie: "cahier_session=previous",
      [BOTID_PROOF_HEADER]: "forged",
      authorization: "Bearer do-not-forward",
      "x-forwarded-for": "forged",
      ...identity,
    }),
    path,
    settings,
    async () => {
      checks++;
      return human();
    },
    async (url, init) => {
      assert.equal(url.href, "https://test.workers.dev/api/session");
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      assert.equal(init.headers.get("cookie"), "cahier_session=previous");
      assert.equal(init.headers.has("authorization"), false);
      assert.equal(init.headers.has("x-forwarded-for"), false);
      assert.equal(
        init.headers.get(RELAY_CLIENT_ADDRESS_HEADER),
        "192.0.2.15",
      );
      assert.equal(
        init.headers.get(RELAY_CLIENT_SIGNATURE_HEADER),
        identity[RELAY_CLIENT_SIGNATURE_HEADER],
      );
      assert.deepEqual(JSON.parse(init.body), { token });
      assert.equal(
        verifyBotIdProof(
          secret,
          path,
          token,
          init.headers.get(BOTID_PROOF_HEADER),
        ),
        true,
      );
      const headers = new Headers({
        "content-type": "application/json",
        [BOTID_PROOF_HEADER]: "must-not-leak",
      });
      headers.append(
        "set-cookie",
        "cahier_session=new; HttpOnly; Secure; SameSite=Strict; Path=/",
      );
      headers.append("set-cookie", "old=; Max-Age=0; Path=/");
      return Response.json({ authenticated: true }, { headers });
    },
  );
  assert.equal(checks, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.getSetCookie().length, 2);
  assert.equal(response.headers.has(BOTID_PROOF_HEADER), false);
  assert.match(response.headers.get("cache-control"), /no-store/);
});

test("BotID relay fails closed before contacting the backend", async () => {
  const noSend = async () => {
    assert.fail("backend must not be called");
  };
  for (const [req, config, verify, status] of [
    [request(undefined, { origin: "null" }), settings, human, 403],
    [
      request(undefined, { origin: "https://attacker.test" }),
      settings,
      human,
      403,
    ],
    [
      request(undefined, { "content-type": "text/plain" }),
      settings,
      human,
      415,
    ],
    [request(), { ...settings, secret: undefined }, human, 503],
    [request("{invalid"), settings, human, 400],
    [request(JSON.stringify({ token: 123 })), settings, human, 400],
    [request(JSON.stringify({ token: "" })), settings, human, 400],
    [
      request(JSON.stringify({ token: "x".repeat(1025) })),
      settings,
      human,
      400,
    ],
    [request("x".repeat(4097)), settings, human, 413],
    [request(), settings, async () => ({ isBot: true, isHuman: false }), 403],
    [request(), settings, async () => ({}), 403],
    [
      request(),
      settings,
      async () => {
        throw new Error("SDK failed with secret");
      },
      503,
    ],
  ]) {
    const result = await keyLogin(req, path, config, verify, noSend);
    assert.equal(result.status, status);
    assert.equal(result.headers.has("set-cookie"), false);
    assert.equal((await result.text()).includes(secret), false);
  }
});

test("disabled local relay skips external checks, strips fake proof, and preserves failed login status", async () => {
  const response = await keyLogin(
    request(),
    path,
    { ...settings, enabled: false },
    async () => {
      assert.fail("no external check");
    },
    async (_url, init) => {
      assert.equal(init.headers.has(BOTID_PROOF_HEADER), false);
      return Response.json({ error: "Clé incorrecte." }, { status: 401 });
    },
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "Clé incorrecte.");
  const unavailable = await keyLogin(
    request(),
    path,
    settings,
    human,
    async () => {
      throw new Error("network");
    },
  );
  assert.equal(unavailable.status, 503);
});

test("configured SDK uses Basic and a real check even under NODE_ENV=development", async (t) => {
  const { botIdLogin } = await import("../../lib/botid-login.ts");
  const contextKey = Symbol.for("@vercel/request-context");
  const previousContext = globalThis[contextKey];
  const keys = [
    "CAHIER_BOTID_ENABLED",
    "CAHIER_BOTID_SECRET",
    "CAHIER_BACKEND_URL",
    "CAHIER_LOCAL_BACKEND",
    "VERCEL_ENV",
    "NODE_ENV",
    "PUBLIC_APP_ORIGIN",
  ];
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  t.after(() => {
    if (previousContext === undefined) delete globalThis[contextKey];
    else globalThis[contextKey] = previousContext;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, {
    CAHIER_BACKEND_URL: "https://archives.example.test",
    CAHIER_BOTID_ENABLED: "true",
    CAHIER_BOTID_SECRET: secret,
    CAHIER_LOCAL_BACKEND: "false",
    VERCEL_ENV: "production",
    NODE_ENV: "development",
    PUBLIC_APP_ORIGIN: "https://test.vercel.app",
  });
  globalThis[contextKey] = {
    get: () => ({
      url: "https://test.vercel.app/auth/key",
      headers: {
        host: "test.vercel.app",
        "x-is-human": "fixture",
        "x-vercel-oidc-token": "test-oidc",
      },
      mutateResponseHeadersBeforeFlush() {},
    }),
  };
  let isBot = true;
  let providerCalls = 0;
  let backendCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).startsWith("https://api.vercel.com/bot-protection/")) {
      providerCalls++;
      const payload = JSON.parse(init.body);
      assert.equal(payload.forceCheckLevel, "basic");
      assert.equal(payload.vercelOidcToken, "test-oidc");
      return Response.json({ isBot, isVerifiedBot: false, bypassed: false });
    }
    backendCalls++;
    assert.equal(String(url), "https://archives.example.test/api/session");
    assert.equal(init.headers.has("x-vercel-oidc-token"), false);
    assert.equal(
      verifyBotIdProof(
        secret,
        path,
        token,
        init.headers.get(BOTID_PROOF_HEADER),
      ),
      true,
    );
    return Response.json({ authenticated: true });
  });
  assert.equal((await botIdLogin(request(), path)).status, 403);
  assert.equal(backendCalls, 0);
  isBot = false;
  assert.equal((await botIdLogin(request(), path)).status, 200);
  assert.equal(backendCalls, 1);
  assert.equal(providerCalls, 2);
});

test("an unresponsive BotID service fails closed with a retryable response", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let checking;
  const started = new Promise((resolve) => {
    checking = resolve;
  });
  const pending = keyLogin(
    request(),
    path,
    settings,
    () => {
      checking();
      return new Promise(() => {});
    },
    async () => {
      assert.fail("backend must not be called");
    },
  );
  await started;
  t.mock.timers.tick(8000);
  const response = await pending;
  assert.equal(response.status, 503);
  assert.equal(response.headers.has("set-cookie"), false);
});
