import type { ErrorRequestHandler } from "express";
import { errorMessage } from "../shared/errors.ts";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createApp } from "./app.ts";
import { accountLoginConfig } from "./account-login.ts";
import { tick } from "./schedule.ts";
import { readDirectory } from "./importer.ts";

const dataDir = resolve(process.env.DATA_DIR || ".local");
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const tokenPath = join(dataDir, "admin-token");
let token = process.env.MARIA_ADMIN_TOKEN;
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
  throw new Error("MARIA_ADMIN_TOKEN doit contenir au moins 32 caractères.");
const viewerPath = join(dataDir, "viewer-token");
let viewerToken = process.env.MARIA_VIEWER_TOKEN;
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
const store = openStore(join(dataDir, "maria.sqlite"));
const app = createApp({
  store,
  token,
  viewerToken,
  privateMode: process.env.PRIVATE_MODE !== "false",
  libraryConfigured: Boolean(process.env.LIBRARY_DIR),
  secureCookies: process.env.SECURE_COOKIES === "true",
  publicOrigin: process.env.PUBLIC_APP_ORIGIN,
  accountLogin: accountLoginConfig(process.env),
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
const server = app.listen(
  Number(process.env.PORT || 3000),
  process.env.HOST || "127.0.0.1",
  () => {
    console.log(
      `Lettre Maria démarrée sur le port ${process.env.PORT || 3000}. Publication : 20 h Europe/Paris.`,
    );
  },
);
async function stop() {
  clearInterval(timer);
  server.close(async () => {
    store.close();
    process.exit(0);
  });
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
