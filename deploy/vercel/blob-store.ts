import { BlobNotFoundError, del, get, put } from "@vercel/blob";
import type { PortableBlobStore } from "../../server/portable/blobs.ts";

const sdk = { del, get, put };
const multipartThreshold = 5 * 1024 * 1024;

function pathname(key: string) {
  if (
    !/^[a-zA-Z0-9._/-]{1,512}$/.test(key) ||
    key.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("VERCEL_BLOB_INVALID_KEY");
  return `cahier/${key}`;
}

function byteRange(
  stream: ReadableStream<Uint8Array>,
  { offset, length }: { offset: number; length: number },
) {
  const reader = stream.getReader();
  let skip = offset;
  let remaining = length;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (remaining > 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error("VERCEL_BLOB_TRUNCATED");
        if (skip >= value.byteLength) {
          skip -= value.byteLength;
          continue;
        }
        const chunk = value.subarray(skip, skip + remaining);
        skip = 0;
        remaining -= chunk.byteLength;
        controller.enqueue(chunk);
        if (remaining > 0) return;
      }
      controller.close();
      await reader.cancel().catch(() => undefined);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export function vercelBlobStore(
  token: string,
  client: typeof sdk = sdk,
): PortableBlobStore {
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN_REQUIRED");
  return {
    async write(
      key: string,
      body: ReadableStream<Uint8Array>,
      size: number | null,
    ) {
      await client.put(pathname(key), body, {
        access: "private",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/octet-stream",
        multipart: size === null || size > multipartThreshold,
      });
    },
    async open(key: string, range?: { offset: number; length: number }) {
      if (
        range &&
        (!Number.isSafeInteger(range.offset) ||
          !Number.isSafeInteger(range.length) ||
          !Number.isSafeInteger(range.offset + range.length) ||
          range.offset < 0 ||
          range.length < 0)
      )
        throw new Error("VERCEL_BLOB_INVALID_RANGE");
      const last = range ? range.offset + range.length - 1 : 0;
      const result = await client.get(pathname(key), {
        access: "private",
        token,
        useCache: false,
        ...(range?.length
          ? { headers: { Range: `bytes=${range.offset}-${last}` } }
          : {}),
      });
      if (!result?.stream) return null;
      if (!range) return result.stream;
      const served = result.headers.get("content-range");
      if (served) {
        const bounds = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/.exec(served);
        if (
          Number(bounds?.[1]) !== range.offset ||
          Number(bounds?.[2]) !== last
        ) {
          await result.stream.cancel();
          throw new Error("VERCEL_BLOB_UNEXPECTED_RANGE");
        }
      }
      return byteRange(result.stream, {
        offset: served ? 0 : range.offset,
        length: range.length,
      });
    },
    async remove(key: string) {
      try {
        await client.del(pathname(key), { token });
      } catch (error) {
        if (!(error instanceof BlobNotFoundError)) throw error;
      }
    },
  };
}
