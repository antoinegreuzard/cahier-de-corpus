import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  localCorpusSettings,
  localCorpusEnvironment,
  createLocalCorpus,
} from "../../scripts/dev-corpus.ts";

test("local corpus refuses remote backends before creating data and preserves dedicated credentials", (t) => {
  const parent = mkdtempSync(path.join(tmpdir(), "cahier-dev-settings-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const directory = path.join(parent, "dedicated");
  const env = { CAHIER_DEV_CORPUS_DIR: directory };
  for (const backend of [
    "https://example.workers.dev",
    "http://192.0.2.10:3001",
    "http://127.0.0.1:9001",
    "http://localhost:3001/path",
    "invalid",
  ])
    assert.throws(
      () => localCorpusSettings({ ...env, CAHIER_BACKEND_URL: backend }),
      /backend distant|API locale/,
    );
  assert.throws(
    () =>
      localCorpusSettings({
        ...env,
        CAHIER_BACKEND_URL: "https://archives.example.test",
      }),
    /backend distant/,
  );
  assert.equal(existsSync(directory), false);
  const settings = localCorpusSettings({
    ...env,
    CAHIER_BACKEND_URL: "http://localhost:3001",
    PUBLIC_APP_ORIGIN: "https://example.invalid",
  });
  assert.equal(settings.origin, "http://127.0.0.1:3000");
  assert.notEqual(settings.admin, settings.reader);
  assert.ok(settings.admin.length >= 32 && settings.reader.length >= 32);
  assert.equal(statSync(settings.keysPath).mode & 0o777, 0o600);
  const keys = JSON.parse(readFileSync(settings.keysPath, "utf8"));
  assert.equal(keys.kind, "cahier-de-corpus-dev-corpus-v1");
  assert.deepEqual(localCorpusSettings(env), settings);
  const legacyKeys = JSON.stringify({
    ...keys,
    kind: "instance-existante-dev-corpus-v1",
  });
  writeFileSync(settings.keysPath, legacyKeys);
  const archiveNamespace = "instance-existante-ExistingArchive";
  mkdirSync(path.join(directory, "state", "do", archiveNamespace), {
    recursive: true,
  });
  assert.deepEqual(localCorpusSettings({ CAHIER_DEV_CORPUS_DIR: directory }), {
    ...settings,
    archiveObject: "instance-existante",
    archiveNamespace,
  });
  assert.equal(readFileSync(settings.keysPath, "utf8"), legacyKeys);
  const unknown = path.join(parent, "unknown");
  mkdirSync(unknown);
  writeFileSync(path.join(unknown, "keep.txt"), "local data");
  assert.throws(
    () => localCorpusSettings({ CAHIER_DEV_CORPUS_DIR: unknown }),
    /rien n’est remplacé/,
  );
  assert.equal(
    readFileSync(path.join(unknown, "keep.txt"), "utf8"),
    "local data",
  );
  assert.equal(existsSync(path.join(unknown, "access.json")), false);
  writeFileSync(settings.keysPath, '{"kind":"unknown"}');
  assert.throws(() => localCorpusSettings(env), /aucun remplacement/);
  assert.equal(readFileSync(settings.keysPath, "utf8"), '{"kind":"unknown"}');
});

test("local corpus child environment excludes inherited production configuration and preserves network controls", () => {
  assert.deepEqual(
    localCorpusEnvironment({
      PATH: "/fixture/bin",
      HTTPS_PROXY: "http://proxy.test",
      NODE_EXTRA_CA_CERTS: "/fixture/ca",
      CODEX_SANDBOX_NETWORK_DISABLED: "1",
      CAHIER_ADMIN_TOKEN: "fixture",
      E2E_ADMIN_TOKEN: "fixture",
      CLOUDFLARE_API_TOKEN: "fixture",
      VERCEL_TOKEN: "fixture",
      OPENAI_API_KEY: "fixture",
      GOOGLE_CLIENT_SECRET: "fixture",
      LIBRARY_DIR: "/fixture/inbox",
      DATA_DIR: "/fixture/data",
      NODE_OPTIONS: "--env-file=fixture.env",
      PUBLIC_APP_ORIGIN: "https://example.invalid",
    }),
    {
      PATH: "/fixture/bin",
      HTTPS_PROXY: "http://proxy.test",
      NODE_EXTRA_CA_CERTS: "/fixture/ca",
      CODEX_SANDBOX_NETWORK_DISABLED: "1",
    },
  );
});

test("local Cloudflare corpus reopens a previous namespace without reseeding or losing data", async (t) => {
  const parent = mkdtempSync(path.join(tmpdir(), "cahier-dev-cloud-"));
  const environment = { CAHIER_DEV_CORPUS_DIR: path.join(parent, "data") };
  const initial = localCorpusSettings(environment);
  const archiveObject = "instance-existante";
  const archiveNamespace = `${archiveObject}-PreviousArchive`;
  const keys = JSON.parse(readFileSync(initial.keysPath, "utf8"));
  writeFileSync(
    initial.keysPath,
    JSON.stringify({ ...keys, kind: `${archiveObject}-dev-corpus-v1` }),
  );
  const settings = {
    ...initial,
    archiveObject,
    archiveNamespace,
    apiPort: 0,
  };
  let cloud = createLocalCorpus(settings);
  t.after(async () => {
    await cloud.mf.dispose();
    rmSync(parent, { recursive: true, force: true });
  });
  const first = await cloud.ready;
  assert.equal(first.seeded, true);
  const namespace = await cloud.mf.getDurableObjectNamespace("ARCHIVE");
  assert.deepEqual(await cloud.mf.listDurableObjectIds("CahierArchive"), [
    namespace.idFromName(settings.archiveObject).toString(),
  ]);
  const request = (route, options = {}) =>
    cloud.mf.dispatchFetch("http://localhost" + route, {
      redirect: "manual",
      ...options,
    });
  const adminHeaders = {
    authorization: `Bearer ${settings.admin}`,
    "content-type": "application/json",
    origin: settings.origin,
  };
  const post = (route, body, headers = adminHeaders) =>
    request(route, { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await request("/api/corpus")).status, 401);
  const login = await post(
    "/api/session",
    { token: settings.reader },
    { "content-type": "application/json", origin: settings.origin },
  );
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const readerHeaders = { cookie };
  assert.equal(
    (await (await request("/api/access", { headers: readerHeaders })).json())
      .role,
    "reader",
  );
  const catalog = await (
    await request("/api/document-catalog", { headers: readerHeaders })
  ).json();
  assert.equal(catalog.total, 9);
  const root = await (
    await request("/api/corpus", { headers: readerHeaders })
  ).json();
  assert.equal(root.snapshot, first.snapshot);
  assert.ok(root.folders.includes("Sources/"));
  for (const [name, mode, fragment] of [
    ["Bienvenue.md", "text", "Données fictives"],
    ["Formats/mesures.csv", "text", "Alpha"],
    ["Formats/resultats.json", "text", '"experience":"fictive"'],
  ]) {
    const response = await request(
      "/api/corpus/file?" + new URLSearchParams({ path: name, mode }),
      { headers: readerHeaders },
    );
    assert.equal(response.status, 200);
    assert.ok((await response.json()).body.includes(fragment));
  }
  const download = await request(
    "/api/corpus/file?path=Bienvenue.md&mode=download",
    { headers: readerHeaders },
  );
  assert.match(download.headers.get("content-disposition"), /attachment/);
  assert.match(await download.text(), /Carnet de démonstration/);
  const html = await request(
    "/api/corpus/file?path=Sources%2Fatlas.html&mode=html",
    {
      headers: {
        ...readerHeaders,
        "sec-fetch-dest": "iframe",
        "sec-fetch-site": "same-origin",
      },
    },
  );
  assert.equal(html.status, 200);
  assert.match(
    html.headers.get("content-security-policy"),
    /sandbox allow-scripts/,
  );
  assert.doesNotMatch(
    html.headers.get("content-security-policy"),
    /allow-same-origin/,
  );
  assert.match(await html.text(), /Atlas de démonstration/);
  const member = await request(
    "/api/corpus/file?" +
      new URLSearchParams({
        path: "Sources/protocole.zip",
        member: "protocole.md",
        mode: "text",
      }),
    { headers: readerHeaders },
  );
  assert.equal(member.status, 200);
  assert.match((await member.json()).body, /Protocole fictif/);
  const metadataSearch = await (
    await request("/api/corpus?q=mesures", { headers: readerHeaders })
  ).json();
  assert.equal(metadataSearch.total, 1);
  const contentSearch = await (
    await request("/api/corpus?q=réservées&scope=content", {
      headers: readerHeaders,
    })
  ).json();
  assert.equal(contentSearch.total, 1);
  assert.equal(
    (
      await post(
        "/api/admin/publish",
        {},
        { cookie, "content-type": "application/json", origin: settings.origin },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await post("/api/admin/import", {
        documents: [
          {
            sourceKey: "local-note.md",
            filename: "local-note.md",
            content: "# Note locale conservée",
          },
        ],
      })
    ).status,
    200,
  );
  assert.equal((await post("/api/admin/publish", {})).status, 200);
  assert.equal(
    (
      await post(
        "/api/session",
        { token: settings.admin },
        {
          "content-type": "application/json",
          origin: "https://foreign.invalid",
        },
      )
    ).status,
    403,
  );
  await cloud.mf.dispose();
  const migrated = localCorpusSettings(environment);
  assert.equal(migrated.archiveObject, archiveObject);
  assert.equal(migrated.archiveNamespace, archiveNamespace);
  cloud = createLocalCorpus({ ...migrated, apiPort: 0 });
  const reopened = await cloud.ready;
  assert.equal(reopened.seeded, false);
  assert.equal(reopened.snapshot, first.snapshot);
  const notes = await (
    await request("/api/documents", { headers: adminHeaders })
  ).json();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].source_key, "local-note.md");
  assert.equal(
    (await (await request("/api/access", { headers: readerHeaders })).json())
      .role,
    "reader",
  );
  assert.deepEqual(
    JSON.parse(readFileSync(settings.keysPath, "utf8")).admin,
    settings.admin,
  );
});
