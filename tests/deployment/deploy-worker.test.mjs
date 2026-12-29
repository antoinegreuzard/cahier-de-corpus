import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { experimental_readRawConfig } from "wrangler";
import { activeR2Configuration } from "../../scripts/deploy-worker.ts";
import { migrateWorkerArchive } from "../../scripts/migrate-worker-config.ts";
import { archive } from "../../worker/archive.ts";

const account = "a".repeat(32);
const token = "fixture-token";
const api = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
const deploymentPath = `${api}/scripts/cahier-de-corpus/deployments`;
const id = "12345678-1234-1234-1234-123456789abc";
const activeVersion = { version_id: id, percentage: 100 };
const bucket = {
  name: "CORPUS_R2",
  type: "r2_bucket",
  bucket_name: "fixture-pilot",
  jurisdiction: "eu",
};
const settings = {
  name: "CORPUS_R2_SETTINGS",
  type: "plain_text",
  text: '{"phase":"pilot","pilotFileIds":["libfile_03","libfile_04"]}',
};

function cloudflare(bindings, versions = [activeVersion]) {
  return async (url, options) => {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, "error");
    if (url === deploymentPath)
      return Response.json({
        success: true,
        result: { deployments: [{ versions }] },
      });
    assert.equal(url, `${api}/workers/cahier-de-corpus/versions/${id}`);
    return Response.json({ success: true, result: { id, bindings } });
  };
}

test("production deployment preserves the active R2 bucket and exact settings", async () => {
  const unrelated = { name: "OAUTH_KV", type: "kv_namespace" };
  assert.deepEqual(
    await activeR2Configuration(
      account,
      token,
      "cahier-de-corpus",
      cloudflare([bucket, settings, unrelated]),
    ),
    {
      binding: {
        binding: "CORPUS_R2",
        bucket_name: "fixture-pilot",
        jurisdiction: "eu",
      },
      settings: settings.text,
    },
  );
  assert.equal(
    await activeR2Configuration(
      account,
      token,
      "cahier-de-corpus",
      cloudflare([unrelated]),
    ),
    null,
  );
});

test("production deployment accepts R2 settings emptied when R2 is disconnected", async () => {
  assert.equal(
    await activeR2Configuration(
      account,
      token,
      "cahier-de-corpus",
      cloudflare([{ ...settings, text: "" }]),
    ),
    null,
  );
});

test("production deployment rejects missing R2 bindings, ambiguous versions and failed reads", async () => {
  for (const binding of [bucket, settings])
    await assert.rejects(
      activeR2Configuration(
        account,
        token,
        "cahier-de-corpus",
        cloudflare([binding]),
      ),
      /configuration R2 active est incomplète/,
    );
  await assert.rejects(
    activeR2Configuration(
      account,
      token,
      "cahier-de-corpus",
      cloudflare([], [activeVersion, { ...activeVersion, percentage: 0 }]),
    ),
    /une seule version active/,
  );
  await assert.rejects(
    activeR2Configuration(
      account,
      token,
      "cahier-de-corpus",
      async () => new Response(null, { status: 403 }),
    ),
    /Lecture Cloudflare impossible \(403\)/,
  );
});

test("the archive binding can reopen an installation's existing object name", () => {
  const ARCHIVE = { getByName: (name) => ({ name }) };
  assert.deepEqual(archive({ ARCHIVE }), { name: "cahier-de-corpus" });
  assert.deepEqual(
    archive({ ARCHIVE, CAHIER_ARCHIVE_OBJECT_NAME: "instance-existante" }),
    { name: "instance-existante" },
  );
});

test("the private Worker migration preserves history, routing and bindings", () => {
  const config = {
    name: "worker-existant",
    main: "./worker/index.ts",
    durable_objects: {
      bindings: [{ name: "ARCHIVE", class_name: "PreviousArchive" }],
    },
    migrations: [{ tag: "v1", new_sqlite_classes: ["PreviousArchive"] }],
    vars: {
      APP_ENV: "production",
      ANCIEN_BACKEND_URL: "https://api.example.test",
      NEXT_PUBLIC_ANCIEN_LINK_ORIGINS: "https://site.example.test",
    },
    secrets: {
      required: ["ANCIEN_ADMIN_TOKEN", "CORPUS_R2_GITHUB_REPOSITORY"],
    },
    r2_buckets: [{ binding: "CORPUS_R2", bucket_name: "originaux" }],
  };
  const upgraded = migrateWorkerArchive(config, {
    archiveObject: "installation-existante",
    previousPrefix: "ANCIEN",
    previousNamespace: "ancien",
  });
  assert.equal(upgraded.name, config.name);
  assert.equal(upgraded.main, config.main);
  assert.deepEqual(upgraded.r2_buckets, config.r2_buckets);
  assert.deepEqual(upgraded.durable_objects?.bindings, [
    { name: "ARCHIVE", class_name: "CahierArchive" },
  ]);
  assert.deepEqual(upgraded.migrations, [
    ...config.migrations,
    {
      tag: "rename-archive-class",
      renamed_classes: [{ from: "PreviousArchive", to: "CahierArchive" }],
    },
  ]);
  assert.deepEqual(upgraded.vars, {
    APP_ENV: "production",
    CAHIER_BACKEND_URL: "https://api.example.test",
    NEXT_PUBLIC_CAHIER_LINK_ORIGINS: "https://site.example.test",
    CAHIER_ARCHIVE_OBJECT_NAME: "installation-existante",
    CAHIER_PREVIOUS_NAMESPACE: "ancien",
  });
  assert.deepEqual(upgraded.secrets?.required, [
    "CAHIER_ADMIN_TOKEN",
    "CORPUS_R2_GITHUB_REPOSITORY",
  ]);
  assert.deepEqual(migrateWorkerArchive(upgraded, {}), upgraded);
  assert.throws(() => migrateWorkerArchive(config, {}), /--archive-object/);
  assert.throws(
    () =>
      migrateWorkerArchive(
        { ...config, migrations: [] },
        {
          archiveObject: "installation-existante",
        },
      ),
    /suite des migrations/,
  );
});

// Runs the real script and the real Wrangler against a local stand-in for the
// Cloudflare API, and returns the metadata of the Worker they send. The upload
// is refused once recorded, which ends the deployment there.
async function deploy(t, config) {
  const directory = await mkdtemp(join(tmpdir(), "cahier-deploy-worker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let uploaded;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const type = req.headers["content-type"] || "";
    let result = {};
    if (req.method === "GET" && req.url.endsWith("/deployments"))
      result = { deployments: [{ versions: [activeVersion] }] };
    else if (req.url.includes("/versions/")) result = { id, bindings: [] };
    else if (req.url.endsWith("/secrets")) result = [];
    else if (req.url.includes("/workers/services/"))
      result = {
        default_environment: {
          environment: "production",
          script: { last_deployed_from: "wrangler" },
        },
      };
    else if (type.startsWith("multipart/form-data")) {
      const form = await new Response(Buffer.concat(chunks), {
        headers: { "content-type": type },
      }).formData();
      const metadata = form.get("metadata");
      uploaded = JSON.parse(
        typeof metadata === "string" ? metadata : await metadata.text(),
      );
      res.statusCode = 400;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        success: res.statusCode === 200,
        errors: res.statusCode === 200 ? [] : [{ code: 1, message: "refus" }],
        messages: [],
        result,
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const local = `http://127.0.0.1:${server.address().port}/client/v4`;
  const redirect = `const request = fetch;
globalThis.fetch = (url, options) =>
  request(String(url).replace("https://api.cloudflare.com/client/v4", ${JSON.stringify(local)}), options);`;
  await writeFile(
    join(directory, "index.js"),
    "export default { fetch() { return new Response(); } };",
  );
  await writeFile(
    join(directory, "private.json"),
    JSON.stringify({
      name: "cahier-fictif",
      main: "index.js",
      compatibility_date: "2026-10-24",
      workers_dev: false,
      preview_urls: false,
      vars: {
        APP_ENV: "production",
        PUBLIC_APP_ORIGIN: "https://archives.example.test",
      },
      ...config,
    }),
  );
  const child = spawn(process.execPath, ["scripts/deploy-worker.ts"], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      WRANGLER_CONFIG: join(directory, "private.json"),
      WRANGLER_LOG_PATH: join(directory, "logs"),
      WRANGLER_SEND_METRICS: "false",
      CLOUDFLARE_ACCOUNT_ID: account,
      CLOUDFLARE_API_TOKEN: token,
      CLOUDFLARE_API_BASE_URL: local,
      CI: "true",
      NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(redirect)}`,
    },
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const [status] = await once(child, "close");
  assert.ok(uploaded, output);
  assert.equal(status, 1, output);
  assert.match(output, /Le déploiement Wrangler a échoué/);
  assert.deepEqual(
    (await readdir(directory)).filter((name) => name.startsWith(".wrangler-")),
    [],
  );
  return uploaded;
}

test("a production deployment keeps the text variables set in the Cloudflare dashboard", async (t) => {
  const metadata = await deploy(t, {});
  // Without the first two, Cloudflare keeps the secrets only.
  assert.deepEqual(metadata.keep_bindings, [
    "plain_text",
    "json",
    "secret_text",
    "secret_key",
  ]);
  assert.ok(
    metadata.bindings.some(
      ({ name, text }) => name === "APP_ENV" && text === "production",
    ),
  );
  // The file no longer sets it: an earlier "false" must not stay active.
  assert.equal(
    metadata.bindings.find(({ name }) => name === "SECURE_COOKIES")?.text,
    "true",
  );
  // An installation can still choose to have its file replace everything.
  assert.deepEqual((await deploy(t, { keep_vars: false })).keep_bindings, [
    "secret_text",
    "secret_key",
  ]);
});

test("the example Worker configurations keep the dashboard variables", () => {
  for (const config of ["wrangler.jsonc", "wrangler.corpus.jsonc"])
    assert.equal(
      experimental_readRawConfig({ config }).rawConfig.keep_vars,
      true,
      config,
    );
});
