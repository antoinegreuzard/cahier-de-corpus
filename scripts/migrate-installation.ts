import { readFile, writeFile } from "node:fs/promises";
import { parseArgs, parseEnv } from "node:util";
import {
  installationEnvName,
  previousInstallationNamespace,
} from "../shared/installation-names.ts";

const { values } = parseArgs({
  options: {
    input: { type: "string" },
    output: { type: "string" },
    "previous-prefix": { type: "string" },
    "previous-namespace": { type: "string" },
    "archive-file": { type: "string" },
    "archive-object": { type: "string" },
    "data-volume": { type: "string" },
  },
});

const { input, output, "previous-prefix": prefix } = values;
if (!input || !output || !prefix)
  throw new Error(
    "Indiquez --input, --output et --previous-prefix. Le fichier produit doit être nouveau.",
  );

const namespace = values["previous-namespace"];
if (namespace && !previousInstallationNamespace(namespace))
  throw new Error("L’espace de noms précédent est invalide.");

const source = await readFile(input, "utf8");
const json = /\.json$/i.test(input);
const nameFor = (name: string) => installationEnvName(name, prefix);
nameFor("");
let previous: unknown;
try {
  previous = json ? JSON.parse(source) : parseEnv(source);
} catch {
  throw new Error("La configuration source est illisible.");
}
if (
  !previous ||
  typeof previous !== "object" ||
  Array.isArray(previous) ||
  Object.values(previous).some((value) => typeof value !== "string")
)
  throw new Error("La configuration doit contenir des variables nommées.");

const renamed = new Map<string, string>();
function assign(name: string, value: string) {
  if (renamed.has(name) && renamed.get(name) !== value)
    throw new Error(
      `Valeurs différentes pour ${name}. Résolvez le conflit dans la configuration source.`,
    );
  renamed.set(name, value);
}
for (const [name, value] of Object.entries(previous) as [string, string][])
  assign(nameFor(name), value);

const additions = [
  ["CAHIER_PREVIOUS_NAMESPACE", namespace],
  ["CAHIER_ARCHIVE_DATABASE_FILE", values["archive-file"]],
  ["CAHIER_ARCHIVE_OBJECT_NAME", values["archive-object"]],
  ["CAHIER_DATA_VOLUME", values["data-volume"]],
  [
    "CAHIER_DATA_VOLUME_EXTERNAL",
    values["data-volume"] !== undefined ? "true" : undefined,
  ],
] as const;
for (const [name, value] of additions) {
  if (value !== undefined) {
    if (!value.trim()) throw new Error(`Renseignez ${name}.`);
    assign(name, value);
  }
}

let migrated: string;
if (json) {
  migrated = JSON.stringify(Object.fromEntries(renamed), null, 2) + "\n";
} else {
  migrated = source.replace(
    /^([ \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_]*)([ \t]*=)/gm,
    (_line, start: string, name: string, equal: string) =>
      `${start}${nameFor(name)}${equal}`,
  );
  for (const [name, value] of additions) {
    if (value !== undefined) migrated += `\n${name}=${JSON.stringify(value)}\n`;
  }
  const parsed = parseEnv(migrated);
  if (
    Object.keys(parsed).length !== renamed.size ||
    [...renamed].some(([name, value]) => parsed[name] !== value)
  )
    throw new Error(
      "La conversion modifierait une valeur. Utilisez un fichier JSON privé pour cette configuration.",
    );
}

await writeFile(output, migrated, { flag: "wx", mode: 0o600 });
console.log(`Configuration migrée (${renamed.size} variables).`);
