import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const PORTABLE_DATABASE = "cahier.sqlite";
export const PORTABLE_ORIGINALS = "originaux";

export function archiveDatabasePath(
  dataDir = process.env.DATA_DIR || ".local",
  filename = process.env.CAHIER_ARCHIVE_DATABASE_FILE || "archive.sqlite",
) {
  if (!filename.trim())
    throw new Error("Le fichier de la base doit être renseigné.");
  return resolve(dataDir, filename);
}

/** Another engine than SQLite only exists in the portable profile. */
export function portableProfile(env: NodeJS.ProcessEnv = process.env) {
  return (
    (env.CAHIER_DATABASE_ENGINE || "sqlite") !== "sqlite" ||
    env.CAHIER_RUNTIME === "portable"
  );
}

function sameFile(left: string, right: string) {
  // The names can differ through a link or on a case-insensitive disk.
  const [a, b] = [left, right].map((path) =>
    statSync(path, { bigint: true, throwIfNoEntry: false }),
  );
  return Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
}

/** Data of the portable profile beside this archive, if there is any. */
export function portableDataBeside(archive: string, dataDir: string) {
  const database = resolve(dataDir, PORTABLE_DATABASE);
  // An archive can have this name.
  if (existsSync(database) && !sameFile(archive, database)) return database;
  // With PostgreSQL or MariaDB, only the originals are in this directory.
  const originals = resolve(dataDir, PORTABLE_ORIGINALS);
  return ["originals", "notes", "collector"].some((kind) =>
    existsSync(resolve(originals, kind)),
  )
    ? originals
    : null;
}

/** The historical archive, never created beside a portable installation. */
export function historicalDatabasePath(
  dataDir = process.env.DATA_DIR || ".local",
) {
  const archive = archiveDatabasePath(dataDir);
  if (portableProfile())
    throw new Error(
      "Cette commande est réservée au profil historique. Sur une installation portable, importer et publier depuis l’administration du site.",
    );
  const portable = portableDataBeside(archive, dataDir);
  if (portable)
    throw new Error(
      `Cette commande est réservée au profil historique et ${portable} appartient au profil portable. Importer et publier depuis l’administration du site. Si le site n’utilise pas ces données, les déplacer hors de DATA_DIR.`,
    );
  return archive;
}
