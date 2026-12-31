import yauzl from "yauzl";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { blobKey } from "./corpus-blobs.ts";
import { composed, type CorpusEntry } from "../shared/corpus.ts";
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
/** Prefer the exact name, then the same name with other accent forms. */
export function archiveMember<T extends { path: string }>(
  members: readonly T[],
  name: string,
) {
  return (
    members.find(({ path }) => path === name) ??
    members.find(({ path }) => composed(path) === composed(name))
  );
}
export async function inspectCorpusZip(
  access: Pick<CorpusAccess, "blobs">,
  file: ArchiveSource,
  member?: string,
  limit = 24 * 1024 * 1024,
) {
  const archive = await openCorpusZip(access, file);
  try {
    return {
      members: archive.members,
      content:
        member === undefined ? undefined : await archive.read(member, limit),
    };
  } finally {
    archive.close();
  }
}

export async function openCorpusZip(
  access: Pick<CorpusAccess, "blobs">,
  file: ArchiveSource,
) {
  const zip = await open(access, file);
  try {
    const { members, entries } = await new Promise<{
      members: { path: string; bytes: number }[];
      entries: Map<string, yauzl.Entry>;
    }>((resolve, reject) => {
      const members: { path: string; bytes: number }[] = [];
      let done = false;
      const names = new Set<string>();
      const indexed = new Map<string, yauzl.Entry>();
      let entryCount = 0;
      const fail = () => {
        if (done) return;
        done = true;
        zip.removeListener("error", fail);
        reject(new CorpusError("ARCHIVE_PREVIEW_UNAVAILABLE"));
      };
      zip.on("error", fail);
      zip.on("end", () => {
        if (done) return;
        done = true;
        zip.removeListener("error", fail);
        resolve({ members, entries: indexed });
      });
      zip.on("entry", (e: yauzl.Entry) => {
        if (++entryCount > 20000 || names.has(e.fileName)) return fail();
        names.add(e.fileName);
        if (e.fileName.endsWith("/")) return zip.readEntry();
        if (
          !safeCorpusPath(e.fileName) ||
          ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000
        )
          return fail();
        members.push({ path: e.fileName, bytes: e.uncompressedSize });
        indexed.set(e.fileName, e);
        zip.readEntry();
      });
      zip.readEntry();
    });
    const names = new Map(
      members.map(({ path }) => [composed(path), path] as const).reverse(),
    );
    let closed = false;
    return {
      members,
      async read(member: string, limit = 24 * 1024 * 1024) {
        const entry =
          entries.get(member) ?? entries.get(names.get(composed(member))!);
        if (!entry) return undefined;
        requireCorpus(
          entry.uncompressedSize <= limit,
          "ARCHIVE_PREVIEW_UNAVAILABLE",
        );
        return new Promise<Buffer>((resolve, reject) => {
          let done = false;
          const fail = () => {
            if (!done) {
              done = true;
              zip.removeListener("error", fail);
              reject(new CorpusError("ARCHIVE_PREVIEW_UNAVAILABLE"));
            }
          };
          zip.once("error", fail);
          zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) return fail();
            const chunks: Buffer[] = [];
            let size = 0;
            stream.on("error", fail);
            stream.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > limit) {
                stream.destroy();
                fail();
              } else chunks.push(chunk);
            });
            stream.on("end", () => {
              if (done) return;
              const content = Buffer.concat(chunks);
              if (
                content.length !== entry.uncompressedSize ||
                crc32(content) !== entry.crc32
              )
                return fail();
              done = true;
              zip.removeListener("error", fail);
              resolve(content);
            });
          });
        });
      },
      close() {
        if (!closed) {
          closed = true;
          zip.close();
        }
      },
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}
