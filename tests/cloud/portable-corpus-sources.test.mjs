import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

async function providerWorker(t, { bindings, outboundService }) {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { DurableObject } from 'cloudflare:workers';
        import { openDurableSqlite } from './server/portable-db/durable.ts';
        import { hostedCorpusSourceFromEnv } from './server/portable/hosted-source.ts';
        import { initializePortableSchema, setting } from './server/portable/schema.ts';
        export class ProviderFixture extends DurableObject {
          async fetch(request) {
            const db = openDurableSqlite(this.ctx.storage);
            await initializePortableSchema(db);
            const source = hostedCorpusSourceFromEnv(this.env, db);
            const [entry] = await source.inventory();
            const body = await source.open(entry);
            return new Response(body, {
              headers: {
                'x-source': source.kind,
                'x-path': encodeURIComponent(entry.path),
                'x-byte-count': String(entry.bytes),
                'x-token-state': await setting(db, 'oneDrive'),
              },
            });
          }
        }
        export default {
          fetch(request, env) {
            return env.PROVIDER.getByName('fixture').fetch(request);
          },
        };
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    conditions: ["workerd", "worker", "browser"],
    external: ["node:*", "cloudflare:*"],
    alias: { "@aws-sdk/xml-builder": "@aws-sdk/xml-builder/dist-cjs/index.js" },
  });
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: "2026-10-24",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      cf: false,
      durableObjects: {
        PROVIDER: { className: "ProviderFixture", useSQLite: true },
      },
      bindings,
      outboundService,
    }),
  );
  t.after(() => runtime.dispose());
  return () => runtime.dispatchFetch("https://worker.example.test/");
}

test("the portable Worker signs S3 requests and streams an unchanged original", async (t) => {
  let calls = 0;
  const fetchProvider = await providerWorker(t, {
    bindings: {
      CORPUS_SOURCE: "s3",
      CORPUS_S3_REGION: "eu-west-3",
      CORPUS_S3_BUCKET: "fictitious-corpus",
      AWS_ACCESS_KEY_ID: "fixture-key",
      AWS_SECRET_ACCESS_KEY: "fixture-secret",
    },
    outboundService: async (request) => {
      calls++;
      const url = new URL(request.url);
      assert.equal(
        url.hostname,
        "fictitious-corpus.s3.eu-west-3.amazonaws.com",
      );
      assert.match(
        request.headers.get("authorization"),
        /^AWS4-HMAC-SHA256 Credential=fixture-key\//,
      );
      if (url.searchParams.get("list-type") === "2")
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
            <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
              <IsTruncated>false</IsTruncated>
              <Contents>
                <Key>notes.md</Key>
                <LastModified>2026-01-01T10:00:00.000Z</LastModified>
                <ETag>"test-etag"</ETag>
                <Size>5</Size>
                <StorageClass>STANDARD</StorageClass>
              </Contents>
            </ListBucketResult>`,
          { headers: { "Content-Type": "application/xml" } },
        );
      assert.equal(url.pathname, "/notes.md");
      assert.equal(request.headers.get("if-match"), '"test-etag"');
      return new Response("notes", {
        headers: {
          "Content-Length": "5",
          ETag: '"test-etag"',
          "Last-Modified": "Thu, 01 Jan 2026 10:00:00 GMT",
        },
      });
    },
  });
  const response = await fetchProvider();
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("x-source"), "s3");
  assert.equal(response.headers.get("x-path"), "notes.md");
  assert.equal(await response.text(), "notes");
  assert.equal(calls, 2);
});

test("the portable Worker selects Google Drive, signs with Web Crypto and streams a native export", async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const account = "drive-fixture@example.test";
  const file = {
    id: "native-id",
    name: "rapport",
    mimeType: "application/vnd.google-apps.document",
    version: "3",
    modifiedTime: "2026-03-16T13:00:00Z",
  };
  let signedRequests = 0;
  const fetchProvider = await providerWorker(t, {
    bindings: {
      CORPUS_SOURCE: "google-drive",
      CORPUS_GOOGLE_FOLDER_ID: "drive-root",
      CORPUS_GOOGLE_CREDENTIALS: JSON.stringify({
        client_email: account,
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      }),
    },
    outboundService: async (request) => {
      const { hostname, pathname, searchParams } = new URL(request.url);
      if (hostname === "oauth2.googleapis.com") {
        assert.equal(pathname, "/token");
        const form = new URLSearchParams(await request.text());
        const [header, payload, signature] = form.get("assertion").split(".");
        assert(
          verify(
            "RSA-SHA256",
            Buffer.from(`${header}.${payload}`),
            publicKey,
            Buffer.from(signature, "base64url"),
          ),
        );
        const claims = JSON.parse(Buffer.from(payload, "base64url"));
        assert.equal(claims.iss, account);
        assert.equal(
          claims.scope,
          "https://www.googleapis.com/auth/drive.readonly",
        );
        signedRequests++;
        return Response.json({
          access_token: "fixture-drive-access",
          expires_in: 3600,
        });
      }
      assert.equal(hostname, "www.googleapis.com");
      assert.equal(
        request.headers.get("authorization"),
        "Bearer fixture-drive-access",
      );
      switch (pathname) {
        case "/drive/v3/files/drive-root":
          return Response.json({
            id: "drive-root",
            name: "Dossier fictif",
            mimeType: "application/vnd.google-apps.folder",
          });
        case "/drive/v3/files":
          assert.equal(
            searchParams.get("q"),
            "'drive-root' in parents and trashed=false",
          );
          return Response.json({ files: [file] });
        case "/drive/v3/files/native-id":
          return Response.json(file);
        case "/drive/v3/files/native-id/export":
          assert.equal(
            searchParams.get("mimeType"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          );
          return new Response("export fictif");
        default:
          assert.fail("Unexpected Drive request");
      }
    },
  });
  const response = await fetchProvider();
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("x-source"), "google-drive");
  assert.equal(response.headers.get("x-path"), "rapport.docx");
  assert.equal(response.headers.get("x-byte-count"), "null");
  assert.equal(await response.text(), "export fictif");
  assert.equal(signedRequests, 1);
});

test("the portable Worker selects OneDrive, persists encrypted refresh tokens and streams without forwarding credentials", async (t) => {
  const file = {
    id: "note",
    name: "exemple.txt",
    size: 7,
    cTag: "revision-1",
    file: { mimeType: "text/plain" },
  };
  const refreshes = [];
  const fetchProvider = await providerWorker(t, {
    bindings: {
      CORPUS_SOURCE: "onedrive",
      CORPUS_ONEDRIVE_DRIVE_ID: "fixture-drive",
      CORPUS_ONEDRIVE_FOLDER_ID: "root-folder",
      CORPUS_ONEDRIVE_CLIENT_ID: "fixture-client",
      CORPUS_ONEDRIVE_CLIENT_SECRET: "fixture-secret",
      CORPUS_ONEDRIVE_REFRESH_TOKEN: "fixture-boot",
      CORPUS_ONEDRIVE_STATE_KEY: Buffer.alloc(32, 4).toString("base64url"),
    },
    outboundService: async (request) => {
      const { hostname, pathname } = new URL(request.url);
      if (hostname === "login.microsoftonline.com") {
        assert.equal(pathname, "/common/oauth2/v2.0/token");
        const form = new URLSearchParams(await request.text());
        assert.equal(form.get("client_secret"), "fixture-secret");
        refreshes.push(form.get("refresh_token"));
        return Response.json({
          access_token: "fixture-graph-access",
          refresh_token: "fixture-rotated",
          expires_in: 3600,
        });
      }
      if (hostname === "demo.files.1drv.com") {
        assert.equal(pathname, "/preauthenticated");
        assert.equal(request.headers.get("authorization"), null);
        return new Response("example");
      }
      assert.equal(hostname, "graph.microsoft.com");
      assert.equal(
        request.headers.get("authorization"),
        "Bearer fixture-graph-access",
      );
      switch (pathname) {
        case "/v1.0/drives/fixture-drive/items/root-folder":
          return Response.json({
            id: "root-folder",
            name: "Dossier fictif",
            folder: {},
          });
        case "/v1.0/drives/fixture-drive/items/root-folder/children":
          return Response.json({ value: [file] });
        case "/v1.0/drives/fixture-drive/items/note":
          return Response.json(file);
        case "/v1.0/drives/fixture-drive/items/note/content":
          return Response.redirect(
            "https://demo.files.1drv.com/preauthenticated",
          );
        default:
          assert.fail("Unexpected Microsoft Graph request");
      }
    },
  });
  for (let iteration = 0; iteration < 2; iteration++) {
    const response = await fetchProvider();
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get("x-source"), "onedrive");
    assert.equal(response.headers.get("x-path"), "exemple.txt");
    const state = response.headers.get("x-token-state");
    assert.match(state, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert(!state.includes("fixture-rotated"));
    assert.equal(await response.text(), "example");
  }
  assert.deepEqual(refreshes, ["fixture-boot", "fixture-rotated"]);
});
