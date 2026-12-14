import yauzl from "yauzl";
import { CorpusError, requireCorpus, sha, type Corpus } from "./corpus.ts";
export const PACK_LIMIT = 8 * 1024 * 1024;
export async function readCorpusPack(
  bytes: Buffer,
  corpus: Corpus,
  runId: string,
) {
  requireCorpus(bytes.length <= PACK_LIMIT, "CORPUS_PACK_TOO_LARGE");
  const members = await new Promise<Map<string, Buffer>>((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip)
          return reject(new CorpusError("INVALID_CORPUS_PACK"));
        const files = new Map<string, Buffer>();
        let total = 0,
          stopped = false;
        const fail = () => {
          if (!stopped) {
            stopped = true;
            zip.close();
            reject(new CorpusError("INVALID_CORPUS_PACK"));
          }
        };
        zip.on("error", fail);
        zip.on("end", () => {
          if (!stopped) resolve(files);
        });
        zip.on("entry", (entry: yauzl.Entry) => {
          const name = entry.fileName;
          if (
            files.has(name) ||
            files.size >= 101 ||
            !(
              name === "manifest.json" ||
              /^files\/libfile_[a-zA-Z0-9]+$/.test(name)
            ) ||
            ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
          )
            return fail();
          if (
            entry.uncompressedSize > PACK_LIMIT ||
            (total += entry.uncompressedSize) > 16 * 1024 * 1024
          )
            return fail();
          zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) return fail();
            const chunks: Buffer[] = [];
            let size = 0;
            stream.on("error", fail);
            stream.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > PACK_LIMIT) {
                stream.destroy();
                fail();
              } else chunks.push(chunk);
            });
            stream.on("end", () => {
              if (!stopped) {
                files.set(name, Buffer.concat(chunks));
                zip.readEntry();
              }
            });
          });
        });
        zip.readEntry();
      },
    );
  });
  let manifest: {
    files: { libraryId: string; metadataAfter: unknown; sha256: string }[];
  };
  try {
    requireCorpus(
      (members.get("manifest.json")?.length || Infinity) <= 1024 * 1024,
      "INVALID_CORPUS_PACK",
    );
    manifest = JSON.parse(members.get("manifest.json")!.toString("utf8"));
  } catch {
    throw new CorpusError("INVALID_CORPUS_PACK");
  }
  requireCorpus(
    Array.isArray(manifest.files) &&
      manifest.files.length > 0 &&
      manifest.files.length <= 100 &&
      members.size === manifest.files.length + 1,
    "INVALID_CORPUS_PACK",
  );
  requireCorpus(
    new Set(manifest.files.map((f) => f.libraryId)).size ===
      manifest.files.length,
    "INVALID_CORPUS_PACK",
  );
  return manifest.files.map((f) => {
    const expected = corpus.expected(runId, f.libraryId, f.metadataAfter);
    const data = members.get(`files/${f.libraryId}`);
    requireCorpus(
      data && data.length === expected.bytes && sha(data) === f.sha256,
      "FILE_INTEGRITY_CHECK_FAILED",
    );
    return { ...f, data };
  });
}
