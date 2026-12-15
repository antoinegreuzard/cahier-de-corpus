import {
  googleDriveSource,
  googleServiceAccountToken,
} from "./google-drive.ts";
import { oneDriveSource, oneDriveTokenProvider } from "./onedrive.ts";
import { s3Source } from "./s3.ts";
import {
  CorpusSourceError,
  requireSource,
  type CorpusSource,
} from "./source.ts";
import {
  encryptedOneDriveTokenState,
  type OneDriveTokenStorage,
} from "./token-state.ts";

export type RemoteCorpusSourceEnv = {
  CORPUS_SOURCE?: string;
  CORPUS_GOOGLE_FOLDER_ID?: string;
  CORPUS_GOOGLE_DRIVE_ID?: string;
  CORPUS_GOOGLE_CREDENTIALS?: string;
  CORPUS_ONEDRIVE_DRIVE_ID?: string;
  CORPUS_ONEDRIVE_FOLDER_ID?: string;
  CORPUS_ONEDRIVE_CLIENT_ID?: string;
  CORPUS_ONEDRIVE_CLIENT_SECRET?: string;
  CORPUS_ONEDRIVE_REFRESH_TOKEN?: string;
  CORPUS_ONEDRIVE_AUTHORIZATION_GENERATION?: string;
  CORPUS_ONEDRIVE_STATE_KEY?: string;
  CORPUS_ONEDRIVE_TENANT?: string;
  CORPUS_S3_BUCKET?: string;
  CORPUS_S3_PREFIX?: string;
  CORPUS_S3_REGION?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
};

export function configuredRemoteCorpusSource(
  env: RemoteCorpusSourceEnv,
  options: {
    oneDriveTokenStorage?: OneDriveTokenStorage;
    fetcher?: typeof fetch;
  } = {},
): CorpusSource | null {
  function required(name: keyof RemoteCorpusSourceEnv) {
    const value = env[name];
    requireSource(value, `CORPUS_SOURCE_MISSING_${name}`);
    return value;
  }
  const { oneDriveTokenStorage, fetcher } = options;
  switch (env.CORPUS_SOURCE || "work") {
    case "work":
    case "directory":
      return null;
    case "google-drive": {
      const credentials = required("CORPUS_GOOGLE_CREDENTIALS");
      return googleDriveSource({
        folderId: required("CORPUS_GOOGLE_FOLDER_ID"),
        driveId: env.CORPUS_GOOGLE_DRIVE_ID,
        accessToken: googleServiceAccountToken(
          async () => credentials,
          fetcher,
        ),
        fetcher,
      });
    }
    case "onedrive": {
      requireSource(
        oneDriveTokenStorage,
        "CORPUS_SOURCE_ONEDRIVE_STATE_REQUIRED",
      );
      const driveId = required("CORPUS_ONEDRIVE_DRIVE_ID");
      const folderId = required("CORPUS_ONEDRIVE_FOLDER_ID");
      const clientId = required("CORPUS_ONEDRIVE_CLIENT_ID");
      const clientSecret = required("CORPUS_ONEDRIVE_CLIENT_SECRET");
      const tenant = env.CORPUS_ONEDRIVE_TENANT || "common";
      const state = encryptedOneDriveTokenState({
        storage: oneDriveTokenStorage,
        key: required("CORPUS_ONEDRIVE_STATE_KEY"),
        context: JSON.stringify([tenant, clientId, driveId, folderId]),
        initialToken: env.CORPUS_ONEDRIVE_REFRESH_TOKEN,
        authorizationGeneration: env.CORPUS_ONEDRIVE_AUTHORIZATION_GENERATION,
      });
      return oneDriveSource({
        driveId,
        folderId,
        accessToken: oneDriveTokenProvider({
          clientId,
          tenant,
          loadClientSecret: async () => clientSecret,
          state,
          fetcher,
        }),
        fetcher,
      });
    }
    case "s3":
      return s3Source({
        region: required("CORPUS_S3_REGION"),
        bucket: required("CORPUS_S3_BUCKET"),
        prefix: env.CORPUS_S3_PREFIX,
        credentials: {
          accessKeyId: required("AWS_ACCESS_KEY_ID"),
          secretAccessKey: required("AWS_SECRET_ACCESS_KEY"),
          sessionToken: env.AWS_SESSION_TOKEN,
        },
      });
    default:
      throw new CorpusSourceError("CORPUS_SOURCE_UNSUPPORTED");
  }
}
