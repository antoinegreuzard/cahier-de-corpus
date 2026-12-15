import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  checkedInventory,
  CorpusSourceError,
  pages,
  requireSource,
  type CorpusSource,
  type CorpusSourceEntry,
} from "./source.ts";

function unavailable(error: unknown): never {
  if (error instanceof CorpusSourceError) throw error;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode;
  if (status === 401 || status === 403)
    throw new CorpusSourceError("CORPUS_SOURCE_AUTH_FAILED");
  if (status === 404 || status === 412)
    throw new CorpusSourceError("CORPUS_SOURCE_CHANGED");
  if (status === 429) throw new CorpusSourceError("CORPUS_SOURCE_RATE_LIMITED");
  throw new CorpusSourceError("CORPUS_SOURCE_UNAVAILABLE");
}

export function s3Source(options: {
  region: string;
  bucket: string;
  prefix?: string;
  client?: Pick<S3Client, "send">;
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
}): CorpusSource {
  const { region, bucket } = options;
  requireSource(
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) &&
      /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region),
    "CORPUS_SOURCE_INVALID_S3_LOCATION",
  );
  const prefix = options.prefix ? options.prefix.replace(/\/+$/, "") + "/" : "";
  const client =
    options.client ??
    new S3Client({
      region,
      ignoreConfiguredEndpointUrls: true,
      credentials: options.credentials,
    });

  return {
    kind: "s3",
    identity: JSON.stringify([region, bucket, prefix]),
    async inventory() {
      try {
        const files: CorpusSourceEntry[] = [];
        for await (const object of pages(async (cursor) => {
          const result = await client.send(
            new ListObjectsV2Command({
              Bucket: bucket,
              Prefix: prefix,
              ContinuationToken: cursor,
            }),
            { abortSignal: AbortSignal.timeout(180_000) },
          );
          requireSource(
            typeof result.IsTruncated === "boolean" &&
              (!result.IsTruncated || result.NextContinuationToken),
            "CORPUS_SOURCE_INCOMPLETE_INVENTORY",
          );
          return {
            items: result.Contents ?? [],
            next: result.IsTruncated ? result.NextContinuationToken : undefined,
          };
        })) {
          const {
            Key: key,
            Size: bytes,
            ETag: etag,
            LastModified: modified,
          } = object;
          requireSource(
            key && key.startsWith(prefix) && bytes !== undefined && etag,
            "CORPUS_SOURCE_INVALID_RESPONSE",
          );
          if (bytes === 0 && key.endsWith("/")) continue;
          requireSource(files.length < 20_000, "CORPUS_SOURCE_TOO_MANY_FILES");
          files.push({
            id: key,
            path: key.slice(prefix.length),
            revision: etag,
            modifiedAt: modified?.toISOString() ?? null,
            mime: null,
            bytes,
          });
        }
        return checkedInventory(files);
      } catch (error) {
        return unavailable(error);
      }
    },
    async open(entry) {
      requireSource(
        entry.id === prefix + entry.path && entry.revision,
        "CORPUS_SOURCE_INVALID_S3_LOCATION",
      );
      try {
        const object = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: entry.id,
            IfMatch: entry.revision,
          }),
          { abortSignal: AbortSignal.timeout(180_000) },
        );
        requireSource(object.Body, "CORPUS_SOURCE_INVALID_RESPONSE");
        const stream = object.Body.transformToWebStream();
        if (
          object.ContentLength !== entry.bytes ||
          object.ETag !== entry.revision ||
          (object.LastModified?.toISOString() ?? null) !== entry.modifiedAt
        ) {
          await stream.cancel().catch(() => undefined);
          throw new CorpusSourceError("CORPUS_SOURCE_CHANGED");
        }
        return stream;
      } catch (error) {
        return unavailable(error);
      }
    },
  };
}
