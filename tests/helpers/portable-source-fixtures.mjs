import assert from "node:assert/strict";
import { openPortableDatabase } from "../../server/portable-db/index.ts";

export const hostedSourceFixtures = [
  ["directory", { CORPUS_SOURCE: "directory", CORPUS_SOURCE_ID: "fixture" }],
  [
    "google-drive",
    {
      CORPUS_SOURCE: "google-drive",
      CORPUS_GOOGLE_FOLDER_ID: "drive-fixture",
      CORPUS_GOOGLE_CREDENTIALS: "{}",
    },
  ],
  [
    "onedrive",
    {
      CORPUS_SOURCE: "onedrive",
      CORPUS_ONEDRIVE_DRIVE_ID: "onedrive-fixture",
      CORPUS_ONEDRIVE_FOLDER_ID: "fixture-folder",
      CORPUS_ONEDRIVE_CLIENT_ID: "fixture-client",
      CORPUS_ONEDRIVE_CLIENT_SECRET: "unused-client-secret-fixture",
      CORPUS_ONEDRIVE_REFRESH_TOKEN: "unused-refresh-token-fixture",
      CORPUS_ONEDRIVE_STATE_KEY: Buffer.alloc(32, 4).toString("base64url"),
    },
  ],
  [
    "s3",
    {
      CORPUS_SOURCE: "s3",
      CORPUS_S3_REGION: "eu-west-3",
      CORPUS_S3_BUCKET: "fixture-bucket",
      AWS_ACCESS_KEY_ID: "unused-access-key-fixture",
      AWS_SECRET_ACCESS_KEY: "unused-secret-key-fixture",
    },
  ],
];

export async function resetHostedSourceFixture({ driver, url, authToken }) {
  assert.ok(
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname),
  );
  const db = openPortableDatabase({ driver, url, authToken });
  try {
    const reset = await db.execute(
      "UPDATE cahier_config SET value='' WHERE name='source' AND value<>'' AND NOT EXISTS (SELECT 1 FROM cahier_runs)",
    );
    assert.equal(reset.changes, 1);
  } finally {
    await db.close();
  }
}
