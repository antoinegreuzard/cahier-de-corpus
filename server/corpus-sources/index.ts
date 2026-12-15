import { readFile } from "node:fs/promises";
import { oneDriveRefreshToken } from "./credentials.ts";
import { directorySource } from "./directory.ts";
import {
  googleDriveSource,
  googleServiceAccountToken,
} from "./google-drive.ts";
import { oneDriveSource } from "./onedrive.ts";
import { s3Source } from "./s3.ts";
import {
  CorpusSourceError,
  requireSource,
  type CorpusSource,
} from "./source.ts";

export type { CorpusSource, CorpusSourceEntry } from "./source.ts";
export { CorpusSourceError } from "./source.ts";

export function configuredCorpusSource(
  env: NodeJS.ProcessEnv = process.env,
  privateDirectory?: string,
): CorpusSource | null {
  function required(name: string) {
    const value = env[name];
    requireSource(value, `CORPUS_SOURCE_MISSING_${name}`);
    return value;
  }
  switch (env.CORPUS_SOURCE || "work") {
    case "work":
      return null;
    case "directory": {
      const source = directorySource(
        required("CORPUS_SOURCE_DIR"),
        privateDirectory,
      );
      const mountedSourceId = env.CORPUS_SOURCE_ID;
      return mountedSourceId
        ? {
            ...source,
            identity: JSON.stringify([source.identity, mountedSourceId]),
          }
        : source;
    }
    case "google-drive": {
      const credentialsFile = required("CORPUS_GOOGLE_CREDENTIALS_FILE");
      return googleDriveSource({
        folderId: required("CORPUS_GOOGLE_FOLDER_ID"),
        driveId: env.CORPUS_GOOGLE_DRIVE_ID,
        accessToken: googleServiceAccountToken(async () =>
          readFile(credentialsFile, "utf8"),
        ),
      });
    }
    case "onedrive":
      return oneDriveSource({
        driveId: required("CORPUS_ONEDRIVE_DRIVE_ID"),
        folderId: required("CORPUS_ONEDRIVE_FOLDER_ID"),
        accessToken: oneDriveRefreshToken({
          clientId: required("CORPUS_ONEDRIVE_CLIENT_ID"),
          clientSecretFile: required("CORPUS_ONEDRIVE_CLIENT_SECRET_FILE"),
          refreshTokenFile: required("CORPUS_ONEDRIVE_REFRESH_TOKEN_FILE"),
          tenant: env.CORPUS_ONEDRIVE_TENANT,
        }),
      });
    case "s3":
      return s3Source({
        region: required("CORPUS_S3_REGION"),
        bucket: required("CORPUS_S3_BUCKET"),
        prefix: env.CORPUS_S3_PREFIX,
      });
    default:
      throw new CorpusSourceError("CORPUS_SOURCE_UNSUPPORTED");
  }
}
