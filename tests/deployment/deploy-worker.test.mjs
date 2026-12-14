import assert from "node:assert/strict";
import test from "node:test";
import { activeR2Configuration } from "../../scripts/deploy-worker.ts";

const account = "a".repeat(32);
const token = "fixture-token";
const api = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
const deploymentPath = `${api}/scripts/lettre-maria/deployments`;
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
    assert.equal(url, `${api}/workers/lettre-maria/versions/${id}`);
    return Response.json({ success: true, result: { id, bindings } });
  };
}

test("production deployment preserves the active R2 bucket and exact settings", async () => {
  const unrelated = { name: "OAUTH_KV", type: "kv_namespace" };
  assert.deepEqual(
    await activeR2Configuration(
      account,
      token,
      "lettre-maria",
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
      "lettre-maria",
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
        "lettre-maria",
        cloudflare([binding]),
      ),
      /configuration R2 active est incomplète/,
    );
  await assert.rejects(
    activeR2Configuration(
      account,
      token,
      "lettre-maria",
      cloudflare([], [activeVersion, { ...activeVersion, percentage: 0 }]),
    ),
    /une seule version active/,
  );
  await assert.rejects(
    activeR2Configuration(
      account,
      token,
      "lettre-maria",
      async () => new Response(null, { status: 403 }),
    ),
    /Lecture Cloudflare impossible \(403\)/,
  );
});
