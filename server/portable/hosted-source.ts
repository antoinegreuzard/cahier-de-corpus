import {
  configuredRemoteCorpusSource,
  type RemoteCorpusSourceEnv,
} from "../corpus-sources/remote.ts";
import type { SqlDatabase } from "../portable-db/database.ts";
import { setting, setSetting } from "./schema.ts";
import type { PortableSource } from "./corpus.ts";

export function hostedCorpusSourceFromEnv(
  env: RemoteCorpusSourceEnv & { CORPUS_SOURCE_ID?: string },
  db: SqlDatabase,
): PortableSource {
  if (env.CORPUS_SOURCE === "directory") {
    if (!env.CORPUS_SOURCE_ID)
      throw new Error("CORPUS_SOURCE_MISSING_CORPUS_SOURCE_ID");
    return { kind: "directory", identity: env.CORPUS_SOURCE_ID };
  }
  const source = configuredRemoteCorpusSource(env, {
    oneDriveTokenStorage: {
      load: async () => (await setting(db, "oneDrive")) || null,
      save: (encrypted) => setSetting(db, "oneDrive", encrypted),
    },
  });
  if (!source) throw new Error("CORPUS_SOURCE_UNSUPPORTED");
  return source;
}
