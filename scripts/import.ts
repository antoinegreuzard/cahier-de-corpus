import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { openStore } from "../server/store.ts";
import { readDirectory, readZip } from "../server/importer.ts";

const path = process.argv[2];
if (!path)
  throw new Error(
    "Usage : npm run import -- /chemin/dossier-ou-export.json-ou-archive.zip",
  );
let records;
if (/\.json$/i.test(path))
  records = JSON.parse(await readFile(path, "utf8")).documents;
else if (/\.zip$/i.test(path)) records = await readZip(await readFile(path));
else records = await readDirectory(path);
const store = openStore(
  join(resolve(process.env.DATA_DIR || ".local"), "maria.sqlite"),
);
try {
  console.log(
    JSON.stringify(
      store.import(records, new Date(), { historical: /\.json$/i.test(path) }),
    ),
  );
} finally {
  store.close();
}
