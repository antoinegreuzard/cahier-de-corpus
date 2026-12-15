import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { createCloud } from "../tests/helpers/cloud.mjs";
import { zipEntries } from "../tests/helpers/library-bundle.mjs";
import { previewFiles } from "../server/preview-fixtures.ts";
import { sha } from "../server/corpus.ts";
import {
  DEMO_CORPUS_FOLDER_ID,
  DEMO_CORPUS_FOLDER_PATH,
} from "../shared/corpus.ts";

const accessKind = "cahier-de-corpus-dev-corpus-v1";
const namedAccessKind = /^([a-z0-9][a-z0-9-]*)-dev-corpus-v1$/;

export function localCorpusSettings(environment: NodeJS.ProcessEnv) {
  const portOf = (value: string | undefined, fallback: number) => {
    const valueOfPort = Number(value || fallback);
    if (
      !Number.isSafeInteger(valueOfPort) ||
      valueOfPort < 1 ||
      valueOfPort > 65535
    )
      throw new Error(
        "PORT et API_PORT doivent être des ports locaux valides.",
      );
    return valueOfPort;
  };
  const port = portOf(environment.PORT, 3000);
  const apiPort = portOf(environment.API_PORT, port + 1);
  if (port === apiPort)
    throw new Error("PORT et API_PORT doivent être distincts.");
  const backend = `http://127.0.0.1:${apiPort}`;
  if (environment.CAHIER_BACKEND_URL) {
    let supplied: URL;
    try {
      supplied = new URL(environment.CAHIER_BACKEND_URL);
    } catch {
      throw new Error(
        "CAHIER_BACKEND_URL doit désigner l’API locale de ce mode.",
      );
    }
    if (
      supplied.origin !== environment.CAHIER_BACKEND_URL ||
      supplied.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(supplied.hostname) ||
      Number(supplied.port || 80) !== apiPort ||
      supplied.username ||
      supplied.password
    )
      throw new Error(
        "dev:corpus refuse un backend distant ou une autre API locale.",
      );
  }
  if (environment.VERCEL)
    throw new Error("dev:corpus est réservé à l’ordinateur de développement.");
  const directory = path.resolve(
    environment.CAHIER_DEV_CORPUS_DIR || ".local/dev-corpus",
  );
  if (
    existsSync(directory) &&
    (!lstatSync(directory).isDirectory() ||
      lstatSync(directory).isSymbolicLink())
  )
    throw new Error(
      "Le répertoire de développement doit être un dossier réel dédié.",
    );
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const keysPath = path.join(directory, "access.json");
  if (!existsSync(keysPath)) {
    if (readdirSync(directory).length)
      throw new Error(
        "Ce dossier contient déjà des données sans configuration dev:corpus ; rien n’est remplacé.",
      );
    writeFileSync(
      keysPath,
      JSON.stringify(
        {
          kind: accessKind,
          admin: randomBytes(32).toString("hex"),
          reader: randomBytes(32).toString("hex"),
        },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  }
  if (!lstatSync(keysPath).isFile() || lstatSync(keysPath).isSymbolicLink())
    throw new Error("Le fichier d’accès local doit être un fichier réel.");
  let keys: { kind?: unknown; admin?: unknown; reader?: unknown };
  try {
    keys = JSON.parse(readFileSync(keysPath, "utf8"));
  } catch {
    throw new Error("Fichier d’accès dev:corpus invalide ; il est conservé.");
  }
  const configuredObject =
    typeof keys?.kind === "string"
      ? namedAccessKind.exec(keys.kind)?.[1]
      : undefined;
  if (
    !configuredObject ||
    typeof keys.admin !== "string" ||
    keys.admin.length < 32 ||
    typeof keys.reader !== "string" ||
    keys.reader.length < 32 ||
    keys.admin === keys.reader
  )
    throw new Error(
      "Clés de développement invalides ; aucun remplacement automatique.",
    );
  const objectState = path.join(directory, "state", "do");
  const persisted = existsSync(objectState)
    ? readdirSync(objectState, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
    : [];
  const namespaces = persisted.filter((name) =>
    name.startsWith(`${configuredObject}-`),
  );
  // An intermediate release wrote the current marker before renaming the archive.
  const previous = new Map<string, string>();
  if (!namespaces.length && keys.kind === accessKind)
    for (const namespace of persisted) {
      const owner = /^([a-z0-9][a-z0-9-]*)-(?:[A-Z][A-Za-z0-9]*)?Archive$/.exec(
        namespace,
      )?.[1];
      if (owner) previous.set(namespace, owner);
    }
  namespaces.push(...previous.keys());
  if (namespaces.length > 1)
    throw new Error(
      "Plusieurs espaces de données correspondent à ce corpus local.",
    );

  return {
    directory,
    keysPath,
    admin: keys.admin,
    reader: keys.reader,
    port,
    apiPort,
    backend,
    origin: `http://127.0.0.1:${port}`,
    archiveObject: previous.get(namespaces[0]) ?? configuredObject,
    archiveNamespace: namespaces[0],
  };
}

export type LocalCorpusSettings = ReturnType<typeof localCorpusSettings>;

export function localCorpusEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key]) =>
        !/TOKEN|SECRET|PASSWORD|API_KEY|^(CAHIER_|CLOUDFLARE_|VERCEL(?:_|$)|E2E_|OAUTH_|GITHUB_|GOOGLE_)|^(DATA_DIR|LIBRARY_DIR|PUBLIC_APP_ORIGIN|NODE_OPTIONS|NODE_V8_COVERAGE)$/.test(
          key,
        ),
    ),
  );
}

export function localCorpusNeedsBuild() {
  const bundle = ".local/worker-bundle/index.js";
  if (!existsSync(bundle)) return true;
  const built = statSync(bundle).mtimeMs;
  const newer = (file: string): boolean =>
    statSync(file).isDirectory()
      ? readdirSync(file).some((name) => newer(path.join(file, name)))
      : statSync(file).mtimeMs > built;
  return [
    "worker",
    "server",
    "shared",
    "scripts/library-sync",
    "scripts/cloud-bundle.ts",
    "package.json",
    "package-lock.json",
    "wrangler.jsonc",
  ].some(newer);
}

export function createLocalCorpus(settings: LocalCorpusSettings) {
  const sample = previewFiles();
  const files = sample.map(([name, body], i) => ({
    libraryId: `libfile_devcorpus${i}`,
    transportId: `file_devcorpus_${i}`,
    path: name,
    bytes: body.length,
    revision: "1",
    modifiedAt: "2026-10-26T00:00:00Z",
    mime: null,
  }));
  const manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: DEMO_CORPUS_FOLDER_PATH },
    complete: true,
    files,
  };
  const fixtureOrigin = "https://dev-corpus.invalid";
  let pack: Buffer | undefined;
  const { mf } = createCloud({
    coverage: false,
    port: settings.apiPort,
    persistence: path.join(settings.directory, "state"),
    archiveObject: settings.archiveObject,
    archiveNamespace: settings.archiveNamespace,
    admin: settings.admin,
    reader: settings.reader,
    oauth: { APP_ENV: "development", PUBLIC_APP_ORIGIN: settings.origin },
    outboundService: async (request: Request) => {
      if (request.url === `${fixtureOrigin}/manifest`)
        return Response.json(manifest);
      if (request.url === `${fixtureOrigin}/pack` && pack)
        return new Response(new Uint8Array(pack));
      // Synthetic resources are served in memory. No outgoing request is forwarded.
      return new Response("Réseau externe désactivé pour dev:corpus.", {
        status: 503,
      });
    },
  });
  const ready = (async () => {
    await mf.ready;
    const request = async (route: string, body?: unknown) => {
      const response = await mf.dispatchFetch("http://localhost" + route, {
        redirect: "manual",
        headers: {
          authorization: `Bearer ${settings.admin}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
      if (!response.ok)
        throw new Error(
          `Initialisation du corpus local refusée : HTTP ${response.status}.`,
        );
      return response.json();
    };
    const existing = (await request("/api/corpus")) as {
      snapshot: string | null;
      total: number;
    };
    if (existing.snapshot)
      return { snapshot: existing.snapshot, seeded: false };
    const ns = await mf.getDurableObjectNamespace("ARCHIVE");
    const stub = ns.getByName(settings.archiveObject);
    const corpusOperation: unknown = Reflect.get(stub, "corpusOperation");
    if (typeof corpusOperation !== "function")
      throw new Error("Le Worker local n’expose pas les opérations du corpus.");
    const operation = async (name: string, args: Record<string, unknown>) => {
      const result: unknown = await Reflect.apply(corpusOperation, stub, [
        name,
        args,
      ]);
      if (!result || typeof result !== "object")
        throw new Error("Réponse du Worker local invalide.");
      const value = result as Record<string, unknown>;
      if (value.error)
        throw new Error(`Initialisation fictive refusée : ${value.error}.`);
      return value;
    };
    const start = await operation("begin", {
      url: `${fixtureOrigin}/manifest`,
    });
    const run = start.run;
    if (
      !run ||
      typeof run !== "object" ||
      !("id" in run) ||
      typeof run.id !== "string" ||
      !("state" in run) ||
      !Array.isArray(start.missing)
    )
      throw new Error("État du transfert fictif invalide.");
    const runId = run.id;
    if (run.state === "staging") {
      const missing = new Set(
        start.missing.map((file: { libraryId: string }) => file.libraryId),
      );
      const pending = files.flatMap((file, i) =>
        missing.has(file.libraryId) ? [{ file, body: sample[i][1] }] : [],
      );
      if (pending.length) {
        pack = zipEntries([
          [
            "manifest.json",
            Buffer.from(
              JSON.stringify({
                files: pending.map(({ file, body }) => ({
                  libraryId: file.libraryId,
                  metadataAfter: file,
                  sha256: sha(body),
                })),
              }),
            ).toString("base64"),
          ],
          ...pending.map(({ file, body }) => [
            `files/${file.libraryId}`,
            body.toString("base64"),
          ]),
        ]);
        await operation("pack", { runId, url: `${fixtureOrigin}/pack` });
        pack = undefined;
      }
      await operation("commit", { runId, url: `${fixtureOrigin}/manifest` });
    }
    await request("/api/admin/publish", { corpusRunId: runId });
    await request("/api/admin/search-index", { action: "enable" });
    for (let i = 0; i < 8; i++) {
      const index = (await request("/api/admin/search-index", {
        action: "step",
      })) as { complete: boolean; paused: string };
      if (index.complete || index.paused) break;
    }
    return { snapshot: runId, seeded: true };
  })();
  return { mf, ready };
}
