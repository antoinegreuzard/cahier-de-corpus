import { openLibsqlDatabase } from "./libsql.ts";
import { openMariaDbDatabase } from "./mariadb.ts";
import { openPostgresDatabase } from "./postgres.ts";
import type { SqlDatabase } from "./database.ts";

const protocols = {
  postgres: ["postgres:", "postgresql:"],
  mariadb: ["mysql:", "mariadb:"],
  libsql: ["libsql:", "https:", "http:"],
};

export function openPortableDatabase(options: {
  driver: "postgres" | "mariadb" | "libsql";
  url: string;
  authToken?: string;
}): SqlDatabase {
  const { driver, url: address, authToken = "" } = options;
  if (!Object.hasOwn(protocols, driver))
    throw new Error("Le moteur de base SQL est inconnu.");
  if (typeof address !== "string" || !address.trim())
    throw new Error("L’adresse de la base SQL est requise.");
  const url = URL.parse(address);
  if (!url?.hostname || url.hash || !protocols[driver].includes(url.protocol))
    throw new Error("L’adresse de la base SQL est invalide pour ce moteur.");
  if (
    driver === "libsql" &&
    (url.protocol === "http:" ||
      url.searchParams.getAll("tls").includes("0")) &&
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    throw new Error("Une adresse chiffrée est requise pour la base libSQL.");
  if (
    driver === "libsql" &&
    (typeof authToken !== "string" || !authToken.trim())
  )
    throw new Error("Le jeton de la base libSQL est requis.");

  try {
    if (driver === "postgres") return openPostgresDatabase(url.href);
    if (driver === "mariadb") return openMariaDbDatabase(url.href);
    return openLibsqlDatabase(url.href, authToken);
  } catch {
    throw new Error("Les options de connexion à la base SQL sont invalides.");
  }
}
