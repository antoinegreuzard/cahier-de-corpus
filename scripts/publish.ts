import { openStore } from "../server/store.ts";
import { historicalDatabasePath } from "../server/archive-database.ts";
const store = openStore(historicalDatabasePath());
try {
  console.log(store.publish() || "Aucune modification à publier.");
} finally {
  store.close();
}
