import { DatabaseSync, backup } from "node:sqlite";
import { resolve, join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { archiveDatabasePath } from "../server/archive-database.ts";
const target = process.argv[2];
if (!target)
  throw new Error("Usage : node scripts/backup.ts /dossier/de/sauvegarde");
const source = archiveDatabasePath();
if (!existsSync(source)) throw new Error("Base de données introuvable.");
mkdirSync(resolve(target), { recursive: true, mode: 0o700 });
const destination = join(
  resolve(target),
  `cahier-de-corpus-${new Date().toISOString().replaceAll(":", "-")}.sqlite`,
);
const db = new DatabaseSync(source, { readOnly: true });
try {
  await backup(db, destination);
  console.log(`Sauvegarde créée : ${destination}`);
} finally {
  db.close();
}
