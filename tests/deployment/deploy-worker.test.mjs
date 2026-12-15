import assert from "node:assert/strict";
import test from "node:test";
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
