import {
  configuredRemoteCorpusSource,
  type RemoteCorpusSourceEnv,
} from "../corpus-sources/remote.ts";
import type { SqlDatabase } from "../portable-db/database.ts";
import { lockedSetting, setting, setSetting } from "./schema.ts";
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
      load: async () =>
        (await setting(db, "oneDriveAuthorization")) ||
        (await setting(db, "oneDrive")) ||
        null,
      replace: (previous, encrypted, generation) =>
        db.transaction(async (tx) => {
          // A pre-upgrade Workflow can still write the legacy slot.
          const authorization = await lockedSetting(
            tx,
            "oneDriveAuthorization",
          );
          const current =
            authorization || (await lockedSetting(tx, "oneDrive")) || null;
          if (current !== previous) return false;
          if (generation) {
            await setSetting(tx, "oneDriveAuthorization", encrypted);
            if (!authorization) await setSetting(tx, "oneDrive", "");
          } else await setSetting(tx, "oneDrive", encrypted);
          return true;
        }),
    },
  });
  if (!source) throw new Error("CORPUS_SOURCE_UNSUPPORTED");
  return source;
}
