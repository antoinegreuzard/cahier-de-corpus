import { openStore } from "../server/store.ts";
import { archiveDatabasePath } from "../server/archive-database.ts";
const store = openStore(archiveDatabasePath());
try {
  console.log(store.publish() || "Aucune modification à publier.");
} finally {
  store.close();
}
