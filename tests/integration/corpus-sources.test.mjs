import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { oneDriveAuthorization } from "../../scripts/onedrive-auth.ts";
import { oneDriveRefreshToken } from "../../server/corpus-sources/credentials.ts";
import { directorySource } from "../../server/corpus-sources/directory.ts";
import {
  googleDriveSource,
  googleServiceAccountToken,
} from "../../server/corpus-sources/google-drive.ts";
import { configuredCorpusSource } from "../../server/corpus-sources/index.ts";
import { oneDriveSource } from "../../server/corpus-sources/onedrive.ts";
import { configuredRemoteCorpusSource } from "../../server/corpus-sources/remote.ts";
import { s3Source } from "../../server/corpus-sources/s3.ts";
import { encryptedOneDriveTokenState } from "../../server/corpus-sources/token-state.ts";
import { openLocalSqlite } from "../../server/portable-db/sqlite.ts";
import { hostedCorpusSourceFromEnv } from "../../server/portable/hosted-source.ts";
import {
  initializePortableSchema,
  setSetting,
  setting,
} from "../../server/portable/schema.ts";

const modifiedAt = "2026-03-16T13:00:00Z";
const text = (body) => new Response(body).text();

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "corpus-sources-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

test("default selection keeps Work and opt-in config reports a missing setting", () => {
  assert.equal(configuredCorpusSource({}), null);
  assert.equal(configuredCorpusSource({ CORPUS_SOURCE: "work" }), null);
  assert.throws(
    () => configuredCorpusSource({ CORPUS_SOURCE: "directory" }),
    /CORPUS_SOURCE_MISSING_CORPUS_SOURCE_DIR/,
  );
  assert.throws(
    () => configuredCorpusSource({ CORPUS_SOURCE: "unknown" }),
    /CORPUS_SOURCE_UNSUPPORTED/,
  );
  const settings = [
    { CORPUS_SOURCE: "directory", CORPUS_SOURCE_DIR: "/inbox" },
    {
      CORPUS_SOURCE: "google-drive",
      CORPUS_GOOGLE_FOLDER_ID: "folder",
      CORPUS_GOOGLE_CREDENTIALS_FILE: "/private/service-account.json",
    },
    {
      CORPUS_SOURCE: "onedrive",
      CORPUS_ONEDRIVE_DRIVE_ID: "drive",
      CORPUS_ONEDRIVE_FOLDER_ID: "folder",
      CORPUS_ONEDRIVE_CLIENT_ID: "client",
      CORPUS_ONEDRIVE_CLIENT_SECRET_FILE: "/private/client-secret",
      CORPUS_ONEDRIVE_REFRESH_TOKEN_FILE: "/private/state/refresh-token",
    },
    {
      CORPUS_SOURCE: "s3",
      CORPUS_S3_REGION: "eu-west-3",
      CORPUS_S3_BUCKET: "fictitious-corpus",
    },
  ];
  for (const env of settings)
    assert.equal(configuredCorpusSource(env).kind, env.CORPUS_SOURCE);
});

test("directory inventory streams originals, rejects changed files and refuses symlinks", async (t) => {
  const directory = await temporaryDirectory(t);
  await mkdir(join(directory, "notes"));
  const file = join(directory, "notes", "example.md");
  await writeFile(file, "# Exemple");
  const corpus = directorySource(directory);
  const [listed] = await corpus.inventory();
  assert.equal(listed.path, "notes/example.md");
  assert.equal(await text(await corpus.open(listed)), "# Exemple");
  await writeFile(file, "# Exemple, version modifiée");
  await assert.rejects(() => corpus.open(listed), /CORPUS_SOURCE_CHANGED/);
  await symlink(file, join(directory, "renvoi.md"));
  await assert.rejects(
    () => corpus.inventory(),
    /CORPUS_SOURCE_REQUIRES_REGULAR_FILES/,
  );
});

test("the directory adapter rejects overlap with private data even after a source remount", async (t) => {
  const root = await temporaryDirectory(t);
  const source = join(root, "inbox");
  const state = join(root, "private");
  await mkdir(source);
  await mkdir(state);
  await writeFile(join(source, "source.txt"), "Fichier de recette");
  const corpus = directorySource(source, state);
  const [entry] = await corpus.inventory();
  await assert.rejects(
    () => directorySource(root, state).inventory(),
    /CORPUS_SOURCE_OVERLAPS_DATA_DIRECTORY/,
  );
  await rename(source, join(root, "unmounted"));
  await symlink(state, source, "dir");
  await assert.rejects(
    () => corpus.inventory(),
    /CORPUS_SOURCE_OVERLAPS_DATA_DIRECTORY/,
  );
  await assert.rejects(
    () => corpus.open(entry),
    /CORPUS_SOURCE_OVERLAPS_DATA_DIRECTORY/,
  );
});

test("Drive follows pages, preserves binary originals, exports Sheets and rejects partial inventories", async () => {
  const root = {
    id: "folder",
    name: "Dossier",
    mimeType: "application/vnd.google-apps.folder",
  };
  const binary = {
    id: "binary",
    name: "a.pdf",
    mimeType: "application/pdf",
    size: "6",
    version: "2",
    modifiedTime: modifiedAt,
  };
  const sheet = {
    id: "sheet",
    name: "inventaire",
    mimeType: "application/vnd.google-apps.spreadsheet",
    version: "4",
    modifiedTime: modifiedAt,
  };
  const shortcut = {
    id: "shortcut",
    name: "Lien",
    mimeType: "application/vnd.google-apps.shortcut",
  };
  let incomplete = false;
  const seen = [];
  const corpus = googleDriveSource({
    folderId: root.id,
    driveId: "shared-drive",
    accessToken: async () => "fake-token",
    fetcher: async (target, options) => {
      const url = new URL(target);
      assert.equal(options.headers.Authorization, "Bearer fake-token");
      assert.equal(options.redirect, "manual");
      seen.push(url);
      if (url.pathname.endsWith("/files/folder")) return Response.json(root);
      if (url.pathname.endsWith("/files")) {
        assert.equal(url.searchParams.get("corpora"), "drive");
        assert.equal(url.searchParams.get("driveId"), "shared-drive");
        assert.equal(
          url.searchParams.get("q"),
          "'folder' in parents and trashed=false",
        );
        return Response.json(
          url.searchParams.has("pageToken")
            ? { files: [sheet, shortcut], incompleteSearch: incomplete }
            : { files: [binary], nextPageToken: "page2" },
        );
      }
      if (url.pathname.endsWith("/files/binary"))
        return url.searchParams.has("alt")
          ? new Response("binary")
          : Response.json(binary);
      if (url.pathname.endsWith("/files/sheet")) return Response.json(sheet);
      assert.equal(url.pathname, "/drive/v3/files/sheet/export");
      assert.equal(
        url.searchParams.get("mimeType"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      return new Response("tableur exporté");
    },
  });
  const [pdf, spreadsheet] = await corpus.inventory();
  assert.equal(pdf.bytes, 6);
  assert.equal(spreadsheet.path, "inventaire.xlsx");
  assert.equal(spreadsheet.bytes, null);
  assert.equal(await text(await corpus.open(pdf)), "binary");
  assert.equal(await text(await corpus.open(spreadsheet)), "tableur exporté");
  assert(seen.some((url) => url.searchParams.get("pageToken") === "page2"));
  incomplete = true;
  await assert.rejects(
    () => corpus.inventory(),
    /CORPUS_SOURCE_INCOMPLETE_INVENTORY/,
  );
});

test("Google signs a scoped service-account assertion without trusting a supplied token endpoint", async (t) => {
  const directory = await temporaryDirectory(t);
  const credentialsFile = join(directory, "google.json");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  await writeFile(
    credentialsFile,
    JSON.stringify({
      client_email: "service-account@example.test",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: "https://ignored.example/token",
    }),
    { mode: 0o600 },
  );
  const accessToken = googleServiceAccountToken(
    () => readFile(credentialsFile, "utf8"),
    async (target, options) => {
      assert.equal(target, "https://oauth2.googleapis.com/token");
      const [header, payload, signature] = options.body
        .get("assertion")
        .split(".");
      assert(
        verify(
          "RSA-SHA256",
          Buffer.from(`${header}.${payload}`),
          publicKey,
          Buffer.from(signature, "base64url"),
        ),
      );
      const claims = JSON.parse(Buffer.from(payload, "base64url"));
      assert.equal(claims.aud, target);
      assert.equal(claims.exp - claims.iat, 3600);
      assert.equal(
        claims.scope,
        "https://www.googleapis.com/auth/drive.readonly",
      );
      return Response.json({ access_token: "fixture-token", expires_in: 3600 });
    },
  );
  assert.equal(await accessToken(), "fixture-token");
  await assert.rejects(
    () =>
      googleServiceAccountToken(() =>
        readFile(join(directory, "absent"), "utf8"),
      )(),
    /CORPUS_SOURCE_AUTH_FAILED/,
  );
});

test("OneDrive follows Graph pages and refreshes an expired download link without forwarding authorization", async () => {
  const graphUrl = "https://graph.microsoft.com/v1.0/drives/drive/items";
  const root = { id: "folder", name: "Dossier", folder: {} };
  const note = {
    id: "note",
    name: "example.txt",
    file: { mimeType: "text/plain" },
    size: 7,
    cTag: "revision-1",
    eTag: "metadata-1",
    lastModifiedDateTime: modifiedAt,
  };
  const downloadHost = "https://demo.files.1drv.com";
  let downloadLinks = 0;
  const downloads = [];
  let nextLink = `${graphUrl}/folder/children?$skiptoken=abcdefgh`;
  const corpus = oneDriveSource({
    driveId: "drive",
    folderId: "folder",
    accessToken: async () => "fake-token",
    fetcher: async (target, options) => {
      const url = new URL(target);
      if (url.origin === downloadHost) {
        assert.equal(options.headers, undefined);
        assert.equal(options.redirect, "manual");
        downloads.push(url.pathname);
        if (url.pathname === "/signed/1")
          return new Response(null, { status: 403 });
        assert.equal(url.pathname, "/signed/2");
        return new Response("example");
      }
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(options.headers.Authorization, "Bearer fake-token");
      if (url.pathname.endsWith("/folder/children")) {
        return Response.json(
          url.searchParams.has("$skiptoken")
            ? { value: [note] }
            : { value: [], "@odata.nextLink": nextLink },
        );
      }
      if (url.pathname.endsWith("/folder")) return Response.json(root);
      if (url.pathname.endsWith("/note")) return Response.json(note);
      assert.equal(url.pathname, "/v1.0/drives/drive/items/note/content");
      return Response.redirect(`${downloadHost}/signed/${++downloadLinks}`);
    },
  });
  const [entry] = await corpus.inventory();
  assert.equal(entry.revision, "revision-1");
  await assert.rejects(() => corpus.open(entry), /CORPUS_SOURCE_AUTH_FAILED/);
  assert.equal(await text(await corpus.open(entry)), "example");
  assert.deepEqual(downloads, ["/signed/1", "/signed/2"]);
  nextLink = "https://elsewhere.example/path";
  await assert.rejects(
    () => corpus.inventory(),
    /CORPUS_SOURCE_INVALID_PAGINATION/,
  );
});

test("OneDrive resumes a rate-limited inventory from the first Graph page", async () => {
  const graphUrl = "https://graph.microsoft.com/v1.0/drives/drive/items";
  const childrenUrl = `${graphUrl}/folder/children`;
  const cursors = [];
  let rateLimited = true;
  const file = (id) => ({
    id,
    name: `${id}.txt`,
    file: { mimeType: "text/plain" },
    size: 7,
  });
  const corpus = oneDriveSource({
    driveId: "drive",
    folderId: "folder",
    accessToken: async () => "fake-token",
    fetcher: async (target) => {
      const url = new URL(target);
      if (`${url.origin}${url.pathname}` === `${graphUrl}/folder`)
        return Response.json({ id: "folder", name: "Dossier", folder: {} });
      assert.equal(`${url.origin}${url.pathname}`, childrenUrl);
      const cursor = url.searchParams.get("$skiptoken");
      cursors.push(cursor);
      if (cursor === "before-retry") return new Response(null, { status: 429 });
      if (cursor === "after-retry")
        return Response.json({ value: [file("second")] });
      assert.equal(cursor, null);
      const nextCursor = rateLimited ? "before-retry" : "after-retry";
      return Response.json({
        value: [file(rateLimited ? "removed" : "first")],
        "@odata.nextLink": `${childrenUrl}?$skiptoken=${nextCursor}`,
      });
    },
  });
  await assert.rejects(() => corpus.inventory(), /CORPUS_SOURCE_RATE_LIMITED/);
  assert.deepEqual(cursors, [null, "before-retry"]);
  rateLimited = false;
  assert.deepEqual(
    (await corpus.inventory()).map(({ path }) => path),
    ["first.txt", "second.txt"],
  );
  assert.deepEqual(cursors, [null, "before-retry", null, "after-retry"]);
});

test("OneDrive retries a failed refresh, stores rotated credentials privately and reuses the access token", async (t) => {
  const directory = await temporaryDirectory(t);
  const clientSecretFile = join(directory, "secret");
  const refreshTokenFile = join(directory, "token");
  await writeFile(clientSecretFile, "fixture-secret", { mode: 0o600 });
  await writeFile(refreshTokenFile, "first-refresh-token", { mode: 0o600 });
  let requests = 0;
  const token = oneDriveRefreshToken({
    clientId: "fixture-client",
    clientSecretFile,
    refreshTokenFile,
    fetcher: async (target, options) => {
      assert.equal(
        target,
        "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      );
      assert.equal(options.body.get("refresh_token"), "first-refresh-token");
      requests++;
      if (requests === 1) return new Response(null, { status: 503 });
      return Response.json({
        access_token: "fixture-access-token",
        refresh_token: "rotated-refresh-token",
        expires_in: 3600,
      });
    },
  });
  await assert.rejects(() => token(), /CORPUS_SOURCE_UNAVAILABLE/);
  assert.equal(await readFile(refreshTokenFile, "utf8"), "first-refresh-token");
  assert.deepEqual(await Promise.all([token(), token()]), [
    "fixture-access-token",
    "fixture-access-token",
  ]);
  assert.equal(await token(), "fixture-access-token");
  assert.equal(requests, 2);
  assert.equal(
    await readFile(refreshTokenFile, "utf8"),
    "rotated-refresh-token",
  );
  assert.equal((await stat(refreshTokenFile)).mode & 0o777, 0o600);
});

test("OneDrive local consent confirms callback state and PKCE before storing a private token", async (t) => {
  const directory = await temporaryDirectory(t);
  const refreshTokenFile = join(directory, "private", "token");
  let requests = 0;
  const auth = oneDriveAuthorization({
    clientId: "fixture-client",
    clientSecret: "fixture-secret",
    refreshTokenFile,
    fetcher: async (target, options) => {
      requests++;
      assert.equal(
        target,
        "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      );
      assert.equal(options.body.get("grant_type"), "authorization_code");
      assert.equal(options.body.get("code"), "fixture-code");
      assert.equal(options.body.get("redirect_uri"), auth.callback.href);
      assert.equal(
        createHash("sha256")
          .update(options.body.get("code_verifier"))
          .digest("base64url"),
        auth.authorize.searchParams.get("code_challenge"),
      );
      return Response.json({
        access_token: "fixture-access-token",
        refresh_token: "initial-refresh-token",
        expires_in: 3600,
      });
    },
  });
  assert.equal(auth.callback.href, "http://localhost:8765/callback");
  assert.equal(
    auth.authorize.searchParams.get("code_challenge_method"),
    "S256",
  );
  assert(auth.authorize.searchParams.get("scope").includes("offline_access"));
  assert(!auth.authorize.href.includes("fixture-secret"));
  const result = new URL(auth.callback);
  result.search = new URLSearchParams({
    state: "incorrect",
    code: "fixture-code",
  });
  await assert.rejects(
    () => auth.complete(result),
    /CORPUS_ONEDRIVE_INVALID_CALLBACK/,
  );
  assert.equal(requests, 0);
  result.searchParams.set("state", auth.authorize.searchParams.get("state"));
  await auth.complete(result);
  assert.equal(
    await readFile(refreshTokenFile, "utf8"),
    "initial-refresh-token",
  );
  assert.equal((await stat(refreshTokenFile)).mode & 0o777, 0o600);
  await assert.rejects(
    () => auth.complete(result),
    /CORPUS_ONEDRIVE_INVALID_CALLBACK/,
  );
  assert.equal(requests, 1);
});

test("remote OneDrive rotates an encrypted refresh token and a separate runtime reuses it", async () => {
  const env = {
    CORPUS_SOURCE: "onedrive",
    CORPUS_ONEDRIVE_DRIVE_ID: "remote-drive",
    CORPUS_ONEDRIVE_FOLDER_ID: "remote-folder",
    CORPUS_ONEDRIVE_CLIENT_ID: "remote-client",
    CORPUS_ONEDRIVE_CLIENT_SECRET: "fixture-client-secret",
    CORPUS_ONEDRIVE_REFRESH_TOKEN: "fixture-bootstrap-token",
    CORPUS_ONEDRIVE_STATE_KEY: Buffer.alloc(32, 4).toString("base64url"),
  };
  let encrypted = null;
  const oneDriveTokenStorage = {
    async load() {
      return encrypted;
    },
    async replace(previous, value) {
      if (encrypted !== previous) return false;
      encrypted = value;
      return true;
    },
  };
  const received = [];
  const fetcher = async (target, options) => {
    const url = new URL(target);
    if (url.pathname.endsWith("/token")) {
      received.push(options.body.get("refresh_token"));
      assert.equal(options.body.get("client_secret"), "fixture-client-secret");
      return Response.json({
        access_token: "fixture-access-token",
        refresh_token: "fixture-rotated-token",
        expires_in: 3600,
      });
    }
    assert.equal(options.headers.Authorization, "Bearer fixture-access-token");
    if (url.pathname.endsWith("/remote-folder"))
      return Response.json({
        id: "remote-folder",
        name: "Dossier",
        folder: {},
      });
    assert(url.pathname.endsWith("/remote-folder/children"));
    return Response.json({ value: [] });
  };
  await configuredRemoteCorpusSource(env, {
    oneDriveTokenStorage,
    fetcher,
  }).inventory();
  assert.match(encrypted, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert(!encrypted.includes("fixture-rotated-token"));
  await configuredRemoteCorpusSource(env, {
    oneDriveTokenStorage,
    fetcher,
  }).inventory();
  assert.deepEqual(received, [
    "fixture-bootstrap-token",
    "fixture-rotated-token",
  ]);
  const anotherScope = encryptedOneDriveTokenState({
    storage: oneDriveTokenStorage,
    key: env.CORPUS_ONEDRIVE_STATE_KEY,
    context: "another-source",
    initialToken: "fixture-bootstrap-token",
  });
  await assert.rejects(
    () => anotherScope.load(),
    /CORPUS_SOURCE_ONEDRIVE_TOKEN_UNREADABLE/,
  );
});

test(
  "hosted OneDrive can replace a revoked authorization without accepting an older concurrent refresh",
  { timeout: 5000 },
  async (t) => {
    const db = openLocalSqlite();
    t.after(() => db.close());
    await initializePortableSchema(db);
    await setSetting(db, "published", "existing-archive");
    const env = {
      CORPUS_SOURCE: "onedrive",
      CORPUS_ONEDRIVE_DRIVE_ID: "fixture-drive",
      CORPUS_ONEDRIVE_FOLDER_ID: "fixture-folder",
      CORPUS_ONEDRIVE_CLIENT_ID: "fixture-client",
      CORPUS_ONEDRIVE_CLIENT_SECRET: "fixture-client-secret",
      CORPUS_ONEDRIVE_REFRESH_TOKEN: "first-authorization",
      CORPUS_ONEDRIVE_STATE_KEY: Buffer.alloc(32, 4).toString("base64url"),
    };
    const oldRefreshStarted = Promise.withResolvers();
    const oldRefreshResponse = Promise.withResolvers();
    const received = [];
    let holdingOldRefresh = false;
    let rotateReplacement = false;
    function grant(refreshToken) {
      return Response.json({
        access_token: "fixture-access-token",
        expires_in: 3600,
        refresh_token: refreshToken,
      });
    }
    t.mock.method(globalThis, "fetch", async (target, options) => {
      const url = new URL(target);
      if (url.pathname.endsWith("/token")) {
        const token = options.body.get("refresh_token");
        received.push(token);
        switch (token) {
          case "first-authorization":
            return grant("revoked-token");
          case "revoked-token":
            if (holdingOldRefresh) {
              oldRefreshStarted.resolve();
              return oldRefreshResponse.promise;
            }
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          case "refused-replacement":
            return new Response(null, { status: 503 });
          case "replacement-authorization":
            return grant(rotateReplacement ? "rotated-replacement" : undefined);
          case "rotated-replacement":
            return grant();
          default:
            assert.fail(`Unexpected fixture refresh token: ${token}`);
        }
      }
      assert.equal(
        options.headers.Authorization,
        "Bearer fixture-access-token",
      );
      if (url.pathname.endsWith("/fixture-folder"))
        return Response.json({
          id: "fixture-folder",
          name: "Dossier",
          folder: {},
        });
      assert(url.pathname.endsWith("/fixture-folder/children"));
      return Response.json({ value: [] });
    });
    const source = (settings) => hostedCorpusSourceFromEnv(settings, db);
    await source(env).inventory();
    const previous = await setting(db, "oneDrive");
    assert.match(previous, /^v1\./);
    await assert.rejects(
      () => source(env).inventory(),
      /CORPUS_SOURCE_UNAVAILABLE/,
    );

    holdingOldRefresh = true;
    const inFlight = assert.rejects(
      source(env).inventory(),
      /CORPUS_SOURCE_UNAVAILABLE/,
    );
    try {
      await oldRefreshStarted.promise;
      const replacement = {
        ...env,
        CORPUS_ONEDRIVE_AUTHORIZATION_GENERATION: "1",
        CORPUS_ONEDRIVE_REFRESH_TOKEN: "replacement-authorization",
      };
      await assert.rejects(
        () =>
          source({
            ...replacement,
            CORPUS_ONEDRIVE_REFRESH_TOKEN: "refused-replacement",
          }).inventory(),
        /CORPUS_SOURCE_UNAVAILABLE/,
      );
      assert.equal(await setting(db, "oneDrive"), previous);
      // Installation succeeds even if the OAuth server returns no rotated token.
      await source(replacement).inventory();
      const installed = await setting(db, "oneDriveAuthorization");
      assert.match(installed, /^v2\.1\./);
      assert(!installed.includes("replacement-authorization"));
      oldRefreshResponse.resolve(grant("late-stale-token"));
      await inFlight;
      assert.equal(await setting(db, "oneDriveAuthorization"), installed);
      assert.equal(await setting(db, "oneDrive"), "");
      // A previous deployment may still update its own slot during rollout.
      await setSetting(db, "oneDrive", previous);

      rotateReplacement = true;
      await source({
        ...replacement,
        CORPUS_ONEDRIVE_REFRESH_TOKEN: undefined,
      }).inventory();
      await source(replacement).inventory();
      assert.deepEqual(received, [
        "first-authorization",
        "revoked-token",
        "revoked-token",
        "refused-replacement",
        "replacement-authorization",
        "replacement-authorization",
        "rotated-replacement",
      ]);
      await assert.rejects(
        () => source(env).inventory(),
        /CORPUS_SOURCE_ONEDRIVE_AUTHORIZATION_OUTDATED/,
      );
      assert.equal(await setting(db, "published"), "existing-archive");
    } finally {
      oldRefreshResponse.resolve(grant("late-stale-token"));
      await inFlight;
    }
  },
);

test("S3 cancels a mismatched download and recovers after listing the new revision", async () => {
  let version = 0;
  let mismatchedLength = false;
  let cancelled = 0;
  const contents = ["notes", "notes révisées"];
  const corpus = s3Source({
    region: "eu-west-3",
    bucket: "fictitious-corpus",
    prefix: "research/",
    client: {
      async send(command) {
        assert.equal(command.input.Bucket, "fictitious-corpus");
        const revision = `"opaque-etag-${version}"`;
        const content = contents[version];
        const bytes = Buffer.byteLength(content);
        if (command.constructor.name === "ListObjectsV2Command") {
          assert.equal(command.input.Prefix, "research/");
          return command.input.ContinuationToken
            ? {
                IsTruncated: false,
                Contents: [
                  {
                    Key: "research/notes.txt",
                    ETag: revision,
                    Size: bytes,
                    LastModified: new Date(modifiedAt),
                  },
                ],
              }
            : {
                IsTruncated: true,
                NextContinuationToken: "page-2",
                Contents: [{ Key: "research/", ETag: '"folder"', Size: 0 }],
              };
        }
        assert.equal(command.input.Key, "research/notes.txt");
        if (command.input.IfMatch !== revision)
          throw Object.assign(new Error("Fixture object replaced"), {
            $metadata: { httpStatusCode: 412 },
          });
        return {
          Body: {
            transformToWebStream: () =>
              mismatchedLength
                ? new ReadableStream({
                    cancel() {
                      cancelled++;
                    },
                  })
                : new Response(content).body,
          },
          ContentLength: mismatchedLength ? bytes + 1 : bytes,
          LastModified: new Date(modifiedAt),
          ETag: revision,
        };
      },
    },
  });
  const [entry] = await corpus.inventory();
  assert.equal(entry.path, "notes.txt");
  assert.equal(await text(await corpus.open(entry)), contents[0]);

  mismatchedLength = true;
  await assert.rejects(() => corpus.open(entry), {
    message: "CORPUS_SOURCE_CHANGED",
  });
  assert.equal(cancelled, 1);

  mismatchedLength = false;
  version++;
  await assert.rejects(() => corpus.open(entry), {
    message: "CORPUS_SOURCE_CHANGED",
  });
  const [updated] = await corpus.inventory();
  assert.equal(updated.path, entry.path);
  assert.notEqual(updated.revision, entry.revision);
  assert.equal(await text(await corpus.open(updated)), contents[1]);
});

test("S3 restarts a complete inventory after a failed or incomplete page", async () => {
  let failure;
  const cursors = [];
  const object = (name) => ({
    Key: `research/${name}.txt`,
    ETag: `"${name}"`,
    Size: 8,
  });
  const corpus = s3Source({
    region: "eu-west-3",
    bucket: "fictitious-corpus",
    prefix: "research/",
    client: {
      async send(command) {
        assert.equal(command.constructor.name, "ListObjectsV2Command");
        const cursor = command.input.ContinuationToken;
        cursors.push(cursor);
        if (cursor === undefined)
          return {
            IsTruncated: true,
            Contents: [object(failure === undefined ? "first" : "removed")],
            NextContinuationToken: "page-2",
          };
        assert.equal(cursor, "page-2");
        if (typeof failure === "number")
          throw Object.assign(new Error("Fixture page unavailable"), {
            $metadata: { httpStatusCode: failure },
          });
        return {
          IsTruncated: failure === "missing-cursor",
          Contents: [object("second")],
        };
      },
    },
  });

  for (const [mode, code] of [
    [429, "CORPUS_SOURCE_RATE_LIMITED"],
    [503, "CORPUS_SOURCE_UNAVAILABLE"],
    ["missing-cursor", "CORPUS_SOURCE_INCOMPLETE_INVENTORY"],
  ]) {
    failure = mode;
    await assert.rejects(() => corpus.inventory(), { message: code });
    assert.deepEqual(cursors.splice(0), [undefined, "page-2"]);
  }

  failure = undefined;
  assert.deepEqual(
    (await corpus.inventory()).map(({ path }) => path),
    ["first.txt", "second.txt"],
  );
  assert.deepEqual(cursors, [undefined, "page-2"]);
});
