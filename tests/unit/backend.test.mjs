import assert from "node:assert/strict";
import test from "node:test";
import {
  backendOrigin,
  configuredBackendOrigin,
} from "../../shared/backend.ts";

const portable = "https://archives.example.test:8443";
const cloudflare = "https://lettre-maria.fixture.workers.dev";

test("an explicit portable origin works on Vercel and a standalone Next server", () => {
  for (const env of [{}, { VERCEL: "1", VERCEL_ENV: "production" }])
    assert.equal(
      configuredBackendOrigin({
        ...env,
        CAHIER_BACKEND_URL: portable,
        MARIA_BACKEND_URL: cloudflare,
      }),
      portable,
    );

  assert.throws(() => backendOrigin(portable), /Origine Cloudflare/);
  assert.throws(() => configuredBackendOrigin({ MARIA_BACKEND_URL: portable }));
});

test("a portable origin must be a canonical HTTPS origin", () => {
  for (const value of [
    "http://archives.example.test",
    `${portable}/`,
    `${portable}/api`,
    `${portable}?preview=1`,
    `${portable}#path`,
    "https://user:password@archives.example.test",
    "not-a-url",
  ])
    assert.throws(
      () =>
        configuredBackendOrigin({
          CAHIER_BACKEND_URL: value,
          MARIA_BACKEND_URL: cloudflare,
        }),
      /CAHIER_BACKEND_URL.*HTTPS/,
    );
});

test("portable configuration keeps existing preview isolation and local defaults", () => {
  const preview = { VERCEL: "1", VERCEL_ENV: "preview" };
  assert.throws(
    () => configuredBackendOrigin({ ...preview, CAHIER_BACKEND_URL: portable }),
    /Backend isolé/,
  );
  const isolated = "https://lettre-maria-pr-42.fixture.workers.dev";
  assert.equal(
    configuredBackendOrigin({ ...preview, MARIA_BACKEND_URL: isolated }),
    isolated,
  );
  assert.equal(
    configuredBackendOrigin({ MARIA_BACKEND_URL: cloudflare }),
    cloudflare,
  );
  assert.equal(
    configuredBackendOrigin({ API_PORT: "4110" }),
    "http://127.0.0.1:4110",
  );
});
