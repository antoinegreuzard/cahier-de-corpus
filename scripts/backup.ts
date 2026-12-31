import { DatabaseSync, backup } from "node:sqlite";
import { resolve, join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import {
  archiveDatabasePath,
  PORTABLE_DATABASE,
  portableDataBeside,
} from "../server/archive-database.ts";
import { backupPortable } from "../server/portable/backup.ts";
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
const portable = portableDataBeside(archive, dataDir);
const hasPortable = portable === join(dataDir, PORTABLE_DATABASE);
// Choosing one of them could report a success without the documents in use.
if (hasArchive && portable)
  throw new Error(
    `Deux profils ont des données dans ce répertoire : ${archive} (historique) et ${portable} (portable). Arrêter l’instance, déplacer hors de DATA_DIR les données que le site n’utilise pas, avec les fichiers -wal et -shm d’une base, puis relancer la sauvegarde.`,
  );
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
