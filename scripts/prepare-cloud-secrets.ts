import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
mkdirSync(".local", { recursive: true, mode: 0o700 });
function key(path: string) {
  if (!existsSync(path))
    writeFileSync(path, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
  return readFileSync(path, "utf8").trim();
}
const secrets = {
  CAHIER_ADMIN_TOKEN: key(".local/admin-token"),
  CAHIER_VIEWER_TOKEN: key(".local/viewer-token"),
};
if (
  secrets.CAHIER_ADMIN_TOKEN.length < 32 ||
  secrets.CAHIER_VIEWER_TOKEN.length < 32 ||
  secrets.CAHIER_ADMIN_TOKEN === secrets.CAHIER_VIEWER_TOKEN
)
  throw new Error(
    "Les clés privées doivent être distinctes et contenir au moins 32 caractères.",
  );
writeFileSync(".local/cloudflare-secrets.json", JSON.stringify(secrets), {
  mode: 0o600,
});
console.log("Clés conservées dans .local ; aucune valeur affichée.");
