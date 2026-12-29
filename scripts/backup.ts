import { DatabaseSync, backup } from "node:sqlite";
import { resolve, join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { archiveDatabasePath } from "../server/archive-database.ts";
import {
  backupPortable,
  PORTABLE_DATABASE,
} from "../server/portable/backup.ts";
// The copy holds every private document, even in a directory open to others.
process.umask(0o077);
const target = process.argv[2];
if (!target)
  throw new Error("Usage : node scripts/backup.ts /dossier/de/sauvegarde");
const engine = process.env.CAHIER_DATABASE_ENGINE || "sqlite";
if (engine !== "sqlite")
  throw new Error(
    "Cette commande sauvegarde SQLite. Pour PostgreSQL ou MariaDB, sauvegarder la base avec les outils du moteur, puis le dossier « originaux » de DATA_DIR.",
  );
const dataDir = resolve(process.env.DATA_DIR || ".local");
const archive = archiveDatabasePath(dataDir);
const hasArchive = existsSync(archive);
// Same rule as the server: the portable profile never starts beside an archive.
const hasPortable = !hasArchive && existsSync(join(dataDir, PORTABLE_DATABASE));
if (!hasArchive && !hasPortable)
  throw new Error("Base de données introuvable.");
mkdirSync(resolve(target), { recursive: true, mode: 0o700 });
const name = join(
  resolve(target),
  `cahier-de-corpus-${new Date().toISOString().replaceAll(":", "-")}`,
);
if (hasPortable) {
  const { files } = await backupPortable(dataDir, name);
  console.log(`Sauvegarde créée : ${name} (base et ${files} originaux).`);
} else {
  const destination = `${name}.sqlite`;
  const db = new DatabaseSync(archive, { readOnly: true });
  try {
    await backup(db, destination);
    console.log(`Sauvegarde créée : ${destination}`);
  } finally {
    db.close();
  }
}
