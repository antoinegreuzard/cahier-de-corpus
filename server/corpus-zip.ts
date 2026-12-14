import yauzl from "yauzl";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { blobKey } from "./corpus-blobs.ts";
import type { CorpusEntry } from "../shared/corpus.ts";
import { CorpusError, requireCorpus, safeCorpusPath } from "./corpus.ts";

type ArchiveSource = Pick<CorpusEntry, "bytes" | "sha256"> & {
  snapshot?: string;
};

function open(access: Pick<CorpusAccess, "blobs">, file: ArchiveSource) {
  // ZIP central-directory reads are small and adjacent. Reuse bounded chunks
  // inside this inspection instead of charging a SQLite read for every field.
  const chunks = new Map<number, Buffer>();
  const chunkBytes = 256 * 1024;
  class Reader extends yauzl.RandomAccessReader {
    _readStreamForRange(start: number, end: number) {
      return Readable.from(
        (async function* () {
          for (let offset = start; offset < end;) {
            const position = Math.floor(offset / chunkBytes),
              base = position * chunkBytes;
            let data = chunks.get(position);
            if (!data) {
              const length = Math.min(chunkBytes, file.bytes - base);
              const object = await access.blobs.get(
                blobKey(file.sha256),
                { offset: base, length },
                file.snapshot,
              );
              requireCorpus(object, "ARCHIVE_UNAVAILABLE");
              const r = object.body.getReader(),
                parts: Uint8Array[] = [];
              let size = 0;
              try {
                while (true) {
                  const { done, value } = await r.read();
                  if (done) break;
                  size += value.length;
                  requireCorpus(size <= length, "INVALID_ARCHIVE");
                  parts.push(value);
                }
              } finally {
                await r.cancel();
              }
              requireCorpus(size === length, "INVALID_ARCHIVE");
              data = Buffer.concat(parts);
              chunks.set(position, data);
              if (chunks.size > 8) chunks.delete(chunks.keys().next().value!);
            }
            const length = Math.min(
              end - offset,
              data.length - (offset - base),
            );
            requireCorpus(length > 0, "INVALID_ARCHIVE");
            yield data.subarray(offset - base, offset - base + length);
            offset += length;
          }
        })(),
      );
    }
  }
  return new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromRandomAccessReader(
      new Reader(),
      file.bytes,
      { lazyEntries: true, validateEntrySizes: true, autoClose: false },
      (e, z) =>
        e || !z ? reject(new CorpusError("INVALID_ARCHIVE")) : resolve(z),
    ),
  );
}
export async function inspectCorpusZip(
  access: Pick<CorpusAccess, "blobs">,
  file: ArchiveSource,
  member?: string,
  limit = 24 * 1024 * 1024,
) {
  const zip = await open(access, file);
  return new Promise<{
    members: { path: string; bytes: number }[];
    content?: Buffer;
  }>((resolve, reject) => {
    const members: { path: string; bytes: number }[] = [];
    let done = false;
    let selected: yauzl.Entry | undefined;
    const names = new Set<string>();
    let entries = 0;
    const fail = () => {
      if (!done) {
        done = true;
        zip.close();
        reject(new CorpusError("ARCHIVE_PREVIEW_UNAVAILABLE"));
      }
    };
    zip.on("error", fail);
    zip.on("end", () => {
      if (done) return;
      if (!selected) {
        done = true;
        zip.close();
        resolve({ members });
        return;
      }
      const e = selected;
      zip.openReadStream(e, (error, stream) => {
        if (error || !stream) return fail();
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on("error", fail);
        stream.on("data", (b: Buffer) => {
          size += b.length;
          if (size > limit) {
            stream.destroy();
            fail();
          } else chunks.push(b);
        });
        stream.on("end", () => {
          if (done) return;
          const content = Buffer.concat(chunks);
          if (
            content.length !== e.uncompressedSize ||
            crc32(content) !== e.crc32
          )
            return fail();
          done = true;
          zip.close();
          resolve({ members, content });
        });
      });
    });
    zip.on("entry", (e: yauzl.Entry) => {
      if (++entries > 20000 || names.has(e.fileName)) return fail();
      names.add(e.fileName);
      if (e.fileName.endsWith("/")) return zip.readEntry();
      if (
        !safeCorpusPath(e.fileName) ||
        ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000
      )
        return fail();
      members.push({ path: e.fileName, bytes: e.uncompressedSize });
      if (member === e.fileName) {
        if (e.uncompressedSize > limit) return fail();
        selected = e;
      }
      zip.readEntry();
    });
    zip.readEntry();
  });
}
