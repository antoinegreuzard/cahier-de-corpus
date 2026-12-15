import assert from "node:assert/strict";
import { realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { experimental_readRawConfig } from "wrangler";
import {
  installationEnvName,
  previousInstallationNamespace,
} from "../shared/installation-names.ts";

type WranglerConfig = ReturnType<
  typeof experimental_readRawConfig
>["rawConfig"];
type ArchiveMigration = {
  archiveObject?: string;
  previousPrefix?: string;
  previousNamespace?: string;
};

const archiveClass = "CahierArchive";
const archiveMigrationTag = "rename-archive-class";

export function migrateWorkerArchive(
  config: WranglerConfig,
  { archiveObject, previousPrefix, previousNamespace }: ArchiveMigration,
): WranglerConfig {
  const bindings = config.durable_objects?.bindings || [];
  const binding = bindings.find(({ name }) => name === "ARCHIVE");
  assert.ok(
    binding?.class_name && !binding.script_name && !binding.environment,
    "Le binding local ARCHIVE doit désigner la classe actuellement installée.",
  );
  const objectName = archiveObject ?? config.vars?.CAHIER_ARCHIVE_OBJECT_NAME;
  assert.ok(
    typeof objectName === "string" &&
      objectName.trim() === objectName &&
      objectName,
    "Renseigner --archive-object avec le nom utilisé par le Worker existant.",
  );

  const rename = (name: string) =>
    previousPrefix ? installationEnvName(name, previousPrefix) : name;
  const vars = new Map<string, NonNullable<WranglerConfig["vars"]>[string]>();
  for (const [name, value] of Object.entries(config.vars || {})) {
    const key = rename(name);
    if (vars.has(key))
      assert.deepEqual(
        vars.get(key),
        value,
        `Valeurs différentes pour ${key}.`,
      );
    vars.set(key, value);
  }
  vars.set("CAHIER_ARCHIVE_OBJECT_NAME", objectName);
  if (previousNamespace !== undefined) {
    const name = previousInstallationNamespace(previousNamespace);
    assert.ok(name, "Espace de noms précédent invalide.");
    vars.set("CAHIER_PREVIOUS_NAMESPACE", name);
  }

  const migrations = config.migrations || [];
  const previous = binding.class_name;
  if (previous !== archiveClass) {
    assert.ok(
      migrations.some(
        (step) =>
          step.new_classes?.includes(previous) ||
          step.new_sqlite_classes?.includes(previous) ||
          step.renamed_classes?.some(({ to }) => to === previous) ||
          step.transferred_classes?.some(({ to }) => to === previous),
      ),
      "Conserver la suite des migrations effectivement déployées pour cette classe.",
    );
    assert.ok(
      migrations.every(({ tag }) => tag !== archiveMigrationTag),
      "Ce tag de migration est déjà utilisé.",
    );
  }

  return {
    ...config,
    durable_objects: {
      ...config.durable_objects,
      bindings: bindings.map((entry) =>
        entry === binding ? { ...entry, class_name: archiveClass } : entry,
      ),
    },
    migrations:
      previous === archiveClass
        ? migrations
        : [
            ...migrations,
            {
              tag: archiveMigrationTag,
              renamed_classes: [{ from: previous, to: archiveClass }],
            },
          ],
    vars: Object.fromEntries(vars),
    ...(config.secrets?.required
      ? {
          secrets: {
            ...config.secrets,
            required: [...new Set(config.secrets.required.map(rename))],
          },
        }
      : {}),
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      config: { type: "string" },
      out: { type: "string" },
      "archive-object": { type: "string" },
      "previous-prefix": { type: "string" },
      "previous-namespace": { type: "string" },
    },
  });
  assert.ok(values.config, "--config doit désigner le fichier Wrangler privé.");
  const config = await realpath(values.config);
  const directory = dirname(config);
  const output = values.out
    ? resolve(values.out)
    : join(directory, ".wrangler-production-migrated.json");
  assert.equal(
    await realpath(dirname(output)),
    directory,
    "Écrire dans le même dossier que la configuration pour conserver ses chemins relatifs.",
  );
  const { rawConfig } = experimental_readRawConfig({ config });
  const migrated = migrateWorkerArchive(rawConfig, {
    archiveObject: values["archive-object"],
    previousPrefix: values["previous-prefix"],
    previousNamespace: values["previous-namespace"],
  });
  await writeFile(output, JSON.stringify(migrated, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(`Configuration privée préparée dans ${output}.`);
}
