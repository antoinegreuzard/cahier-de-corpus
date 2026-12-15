import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { oneDriveTokenProvider } from "./onedrive.ts";
import { CorpusSourceError, requireSource } from "./source.ts";

export async function saveOneDriveToken(file: string, token: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, token, { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new CorpusSourceError("CORPUS_SOURCE_TOKEN_STORAGE_FAILED");
  }
}

export function oneDriveRefreshToken(options: {
  clientId: string;
  clientSecretFile: string;
  refreshTokenFile: string;
  tenant?: string;
  fetcher?: typeof fetch;
}) {
  const { clientId, clientSecretFile, refreshTokenFile, tenant, fetcher } =
    options;
  requireSource(
    resolve(clientSecretFile) !== resolve(refreshTokenFile),
    "CORPUS_SOURCE_INVALID_ONEDRIVE_TOKEN_FILE",
  );
  return oneDriveTokenProvider({
    clientId,
    tenant,
    fetcher,
    loadClientSecret: async () =>
      (await readFile(clientSecretFile, "utf8")).trim(),
    state: {
      async load() {
        const info = await stat(refreshTokenFile);
        requireSource(
          info.isFile() && (info.mode & 0o077) === 0,
          "CORPUS_SOURCE_INSECURE_TOKEN_FILE",
        );
        return (await readFile(refreshTokenFile, "utf8")).trim();
      },
      async save(token, previous) {
        if (token !== previous)
          await saveOneDriveToken(refreshTokenFile, token);
      },
    },
  });
}
