import { resolve } from "node:path";

export function archiveDatabasePath(
  dataDir = process.env.DATA_DIR || ".local",
  filename = process.env.CAHIER_ARCHIVE_DATABASE_FILE || "archive.sqlite",
) {
  if (!filename.trim())
    throw new Error("Le fichier de la base doit être renseigné.");
  return resolve(dataDir, filename);
}
