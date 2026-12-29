import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { experimental_readRawConfig } from "wrangler";

type DeploymentList = {
  deployments: { versions: { percentage: number; version_id: string }[] }[];
};
type WorkerVersion = {
  id: string;
  bindings: {
    name: string;
    type: string;
    bucket_name?: string;
    jurisdiction?: string;
    text?: string;
  }[];
};

export async function activeR2Configuration(
  account: string,
  token: string,
  worker: string,
  request: typeof fetch = fetch,
) {
  assert.ok(
    /^[a-f0-9]{32}$/.test(account) && token,
    "Accès Cloudflare requis.",
  );
  assert.match(worker, /^[a-z0-9][a-z0-9-]*$/);
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
  async function get<T>(path: string): Promise<T> {
    const response = await request(base + path, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(`Lecture Cloudflare impossible (${response.status}).`);
    const data = await response.json();
    if (!data.success) throw new Error("Réponse Cloudflare invalide.");
    return data.result;
  }

  const { deployments } = await get<DeploymentList>(
    `/scripts/${worker}/deployments`,
  );
  const versions = deployments[0]?.versions;
  const version = versions?.[0];
  assert.ok(
    versions?.length === 1 &&
      version?.percentage === 100 &&
      /^[a-f0-9-]{36}$/i.test(version.version_id),
    "Le déploiement doit avoir une seule version active à 100 %.",
  );

  const active = await get<WorkerVersion>(
    `/workers/${worker}/versions/${version.version_id}`,
  );
  assert.ok(
    active.id === version.version_id && Array.isArray(active.bindings),
    "Impossible d’identifier les bindings de la version active.",
  );
  const bucket = active.bindings.find(({ name }) => name === "CORPUS_R2");
  const settings = active.bindings.find(
    ({ name }) => name === "CORPUS_R2_SETTINGS",
  );
  // Empty settings disable R2: a kept variable cannot be removed by the file.
  if (!bucket && !settings?.text) return null;
  assert.ok(
    bucket?.type === "r2_bucket" &&
      bucket.bucket_name &&
      settings?.type === "plain_text" &&
      settings.text,
    "La configuration R2 active est incomplète.",
  );
  return {
    binding: {
      binding: bucket.name,
      bucket_name: bucket.bucket_name,
      ...(bucket.jurisdiction && { jurisdiction: bucket.jurisdiction }),
    },
    settings: settings.text,
  };
}

if (import.meta.main) {
  assert.ok(process.env.WRANGLER_CONFIG, "WRANGLER_CONFIG est requis.");
  const configPath = await realpath(process.env.WRANGLER_CONFIG);
  assert.notEqual(
    configPath,
    await realpath("wrangler.jsonc"),
    "Configurer WRANGLER_CONFIG avec le fichier privé du Worker.",
  );
  const { rawConfig } = experimental_readRawConfig({ config: configPath });
  const worker = rawConfig.name || "";
  const origin =
    process.env.PUBLIC_APP_ORIGIN || rawConfig.vars?.PUBLIC_APP_ORIGIN;
  assert.ok(typeof origin === "string", "PUBLIC_APP_ORIGIN est requise.");
  const url = new URL(origin);
  assert.ok(url.protocol === "https:" && url.origin === origin);
  assert.equal(rawConfig.vars?.APP_ENV, "production");
  const r2 = await activeR2Configuration(
    process.env.CLOUDFLARE_ACCOUNT_ID || "",
    process.env.CLOUDFLARE_API_TOKEN || "",
    worker,
  );
  const temporaryConfig = join(
    dirname(configPath),
    `.wrangler-production-${randomUUID()}.json`,
  );
  const bindings: { binding: string }[] = rawConfig.r2_buckets ?? [];
  await writeFile(
    temporaryConfig,
    JSON.stringify({
      ...rawConfig,
      // Wrangler otherwise deletes the text variables set in the dashboard.
      keep_vars: rawConfig.keep_vars ?? true,
      vars: {
        // The Worker's default, so that a value removed from the file is not
        // kept from the previous deployment.
        SECURE_COOKIES: "true",
        ...rawConfig.vars,
        PUBLIC_APP_ORIGIN: origin,
        ...(r2 ? { CORPUS_R2_SETTINGS: r2.settings } : {}),
      },
      ...(r2
        ? {
            r2_buckets: [
              ...bindings.filter(
                ({ binding }) => binding !== r2.binding.binding,
              ),
              r2.binding,
            ],
          }
        : {}),
    }),
    { flag: "wx", mode: 0o600 },
  );
  try {
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        "deploy",
        "--config",
        temporaryConfig,
      ],
      { stdio: "inherit" },
    );
    if (result.status !== 0)
      throw new Error("Le déploiement Wrangler a échoué.");
  } finally {
    await unlink(temporaryConfig);
  }
}
