import { readFile } from "node:fs/promises";
import { openStore } from "../server/store.ts";
import { historicalDatabasePath } from "../server/archive-database.ts";
import { readDirectory, readZip } from "../server/importer.ts";

const path = process.argv[2];
if (!path)
  throw new Error(
    "Usage : npm run import -- /chemin/dossier-ou-export.json-ou-archive.zip",
  );
const database = historicalDatabasePath();
let records;
if (/\.json$/i.test(path))
  records = JSON.parse(await readFile(path, "utf8")).documents;
else if (/\.zip$/i.test(path)) records = await readZip(await readFile(path));
else records = await readDirectory(path);
const store = openStore(database);
try {
  console.log(
    JSON.stringify(
      store.import(records, new Date(), { historical: /\.json$/i.test(path) }),
    ),
  );
} finally {
  store.close();
}
