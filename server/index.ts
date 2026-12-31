import type { ErrorRequestHandler } from "express";
import { configuredAccessKeys } from "../shared/access-keys.ts";
import { errorMessage } from "../shared/errors.ts";
import { SITE_NAME } from "../shared/branding.ts";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import {
  archiveDatabasePath,
  portableDataBeside,
  portableProfile,
} from "./archive-database.ts";
import { createApp } from "./app.ts";
import { accountLoginConfig } from "./account-login.ts";
import { tick } from "./schedule.ts";
import { readDirectory } from "./importer.ts";
import { configuredCorpusSource } from "./corpus-sources/index.ts";
import { nodeCorpus } from "./node-corpus.ts";
import { hasConfiguredCorpus } from "./source-sync.ts";
import { sqliteSessions } from "./sqlite-sessions.ts";
import { trustedRelayClientAddress } from "../shared/relay-identity.ts";

const dataDir = resolve(process.env.DATA_DIR || ".local");
const archiveFile = archiveDatabasePath(dataDir);
const source = configuredCorpusSource(process.env, dataDir);
const configuredEngine = process.env.CAHIER_DATABASE_ENGINE || "sqlite";
const engine =
  configuredEngine === "postgresql" ? "postgres" : configuredEngine;
if (engine !== "sqlite" && engine !== "postgres" && engine !== "mariadb")
  throw new Error(
    "CAHIER_DATABASE_ENGINE doit désigner SQLite, PostgreSQL ou MariaDB.",
  );
const portableRuntime = portableProfile();
if (portableRuntime && !source)
  throw new Error("Une source de corpus est requise pour le profil portable.");
if (portableRuntime && existsSync(archiveFile))
  throw new Error(
    "Le profil portable requiert un répertoire de données distinct de l’installation historique.",
  );
if (
  !portableRuntime &&
  !existsSync(archiveFile) &&
  portableDataBeside(archiveFile, dataDir)
)
  throw new Error(
    "Ce répertoire de données contient des données du profil portable. Rétablir sa configuration (CAHIER_RUNTIME=portable ou CAHIER_DATABASE_ENGINE) ou choisir un autre DATA_DIR.",
  );
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const tokenPath = join(dataDir, "admin-token");
const keys = configuredAccessKeys(process.env);
let token = keys.adminToken;
if (!token) {
  if (!existsSync(tokenPath))
    writeFileSync(tokenPath, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
  token = readFileSync(tokenPath, "utf8").trim();
  console.log(
    `Clé d’administration conservée dans ${tokenPath} (ne pas publier ce fichier).`,
  );
}
if (token.length < 32)
  throw new Error(
    "La clé d’administration doit contenir au moins 32 caractères.",
  );
const viewerPath = join(dataDir, "viewer-token");
let viewerToken = keys.readerToken;
if (!viewerToken) {
  if (!existsSync(viewerPath))
    writeFileSync(viewerPath, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
  viewerToken = readFileSync(viewerPath, "utf8").trim();
  console.log(`Clé de consultation conservée dans ${viewerPath}.`);
}
if (viewerToken.length < 32 || viewerToken === token)
  throw new Error(
    "La clé de consultation doit être distincte et contenir au moins 32 caractères.",
  );
if (portableRuntime && source) {
  const { startPortableNode } = await import("./portable/node.ts");
  const runtime = await startPortableNode({
    engine,
    dataDir,
    source,
    adminToken: token,
    readerToken: viewerToken,
  });
  console.log(
    `${SITE_NAME} est disponible sur le port ${process.env.PORT || 3000}. Publication à 20 h Europe/Paris.`,
  );
  process.on("SIGTERM", () => {
    void runtime.stop();
  });
  process.on("SIGINT", () => {
    void runtime.stop();
  });
} else {
  const store = openStore(archiveFile);
  if (!source && hasConfiguredCorpus(store))
    throw new Error(
      "Rétablir la configuration de la source du corpus de cette instance.",
    );
  const portable = source
    ? await nodeCorpus(store, source, dataDir)
    : undefined;
  const accountLogin = accountLoginConfig(process.env);
  const relaySecret = process.env.CAHIER_RELAY_SECRET;
  const app = createApp({
    store,
    token,
    viewerToken,
    privateMode: Boolean(portable) || process.env.PRIVATE_MODE !== "false",
    libraryConfigured: Boolean(process.env.LIBRARY_DIR),
    secureCookies: process.env.SECURE_COOKIES === "true",
    previousNamespace: process.env.CAHIER_PREVIOUS_NAMESPACE,
    publicOrigin: process.env.PUBLIC_APP_ORIGIN,
    accountLogin,
    corpusAccess: portable?.access,
    corpusSync: portable?.sync,
    sessionStore: portable
      ? sqliteSessions(
          store.db,
          JSON.stringify([token, viewerToken, accountLogin]),
        )
      : undefined,
    clientAddress: relaySecret
      ? (request) =>
          trustedRelayClientAddress(
            request.headers,
            request.socket.remoteAddress,
            relaySecret,
          )
      : undefined,
  });
  const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error("Requête refusée :", error.type || error.name);
    res.status(error.status || 500).json({
      error:
        error.status === 413 ? "Lot trop volumineux." : "La requête a échoué.",
    });
  };
  app.use(errorHandler);
  let busy = false;
  async function cycle() {
    if (busy) return;
    busy = true;
    try {
      if (process.env.LIBRARY_DIR) {
        try {
          const records = await readDirectory(process.env.LIBRARY_DIR);
          if (records.length) store.import(records);
          store.setSetting("libraryLastSync", new Date().toISOString());
          store.setSetting("librarySyncError", "");
        } catch (error) {
          store.setSetting("librarySyncError", errorMessage(error));
          console.error(
            "Synchronisation du dossier impossible ; les archives existantes sont conservées.",
          );
        }
      }
      const result = tick(store);
      if (result)
        console.log(
          `Publication quotidienne ${result.date} : ${result.count} version(s).`,
        );
    } catch (error) {
      console.error("Publication quotidienne en échec :", errorMessage(error));
    } finally {
      busy = false;
    }
  }
  // Establish the schedule before the first import: no unexpected initial publication.
  if (!store.getSetting("lastDailyDate")) tick(store);
  await cycle();
  const timer = setInterval(cycle, 30000);
  let corpusWork: Promise<void> | null = null;
  function tickCorpus() {
    if (!portable || corpusWork) return;
    corpusWork = portable
      .tick()
      .catch(() => {
        console.error("CORPUS_BACKGROUND_TASK_FAILED");
      })
      .finally(() => {
        corpusWork = null;
      });
  }
  const corpusTimer = portable ? setInterval(tickCorpus, 2000) : undefined;
  tickCorpus();
  const server = app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
    () => {
      console.log(
        `${SITE_NAME} est disponible sur le port ${process.env.PORT || 3000}. Publication à 20 h Europe/Paris.`,
      );
    },
  );
  async function stop() {
    clearInterval(timer);
    clearInterval(corpusTimer);
    server.close(async () => {
      await portable?.sync.stop();
      await corpusWork;
      store.close();
      process.exit(0);
    });
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
