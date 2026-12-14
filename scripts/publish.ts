import { resolve, join } from "node:path";
import { openStore } from "../server/store.ts";
const store = openStore(
  join(resolve(process.env.DATA_DIR || ".local"), "maria.sqlite"),
);
try {
  console.log(store.publish() || "Aucune modification à publier.");
} finally {
  store.close();
}
