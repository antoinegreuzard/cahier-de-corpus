import yauzl from "yauzl";
import { readdir, readFile, lstat, realpath } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { LEGACY_LIBRARY_IMPORT_ORIGIN } from "../shared/branding.ts";
import { MAX_FILE_SIZE } from "./archive.ts";

const allowed = /\.(md|markdown|txt|csv|json|pdf|html?|png|jpe?g|webp|svg)$/i;
export function fileRecord(
  filename: string,
  bytes: Buffer,
  origin = LEGACY_LIBRARY_IMPORT_ORIGIN,
) {
  filename = filename.replaceAll("\\", "/");
  const category = /veille/i.test(filename)
    ? "veille"
    : /plan/i.test(filename)
      ? "plan"
      : /contact|correspondance/i.test(filename)
        ? "correspondance"
        : /rapport|resultat/i.test(filename)
          ? "resultats"
          : /suivi|atlas|releve/i.test(filename)
            ? "travaux"
            : "sources";
  return {
    sourceKey: filename,
    filename: filename.split("/").at(-1),
    dataBase64: bytes.toString("base64"),
    category,
    origin,
  };
}

export async function readDirectory(directory: string) {
  const root = await realpath(directory);
  const records: ReturnType<typeof fileRecord>[] = [];
  let total = 0;
  async function visit(path: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = resolve(path, entry.name);
      if (entry.isSymbolicLink())
        throw new Error("Les liens symboliques ne sont pas importés.");
      if (entry.isDirectory()) {
        await visit(full);
        continue;
      }
      if (!entry.isFile() || !allowed.test(entry.name)) continue;
      const info = await lstat(full);
      if (info.size > MAX_FILE_SIZE)
        throw new Error("Un document dépasse 10 Mo.");
      total += info.size;
      if (total > 100 * 1024 * 1024 || records.length >= 1000)
        throw new Error("Le dossier dépasse 100 Mo ou 1 000 fichiers.");
      records.push(
        fileRecord(
          relative(root, full).split(sep).join("/"),
          await readFile(full),
        ),
      );
    }
  }
  await visit(root);
  return records;
}

export function readZip(
  buffer: Buffer,
  {
    totalBytes = 100 * 1024 * 1024,
    strictPaths,
  }: { totalBytes?: number; strictPaths?: readonly string[] } = {},
) {
  return new Promise<ReturnType<typeof fileRecord>[]>(
    (resolvePromise, reject) => {
      yauzl.fromBuffer(
        buffer,
        { lazyEntries: true, validateEntrySizes: true },
        (error, zip) => {
          if (error || !zip) {
            reject(new Error("Archive ZIP invalide."));
            return;
          }
          const records: ReturnType<typeof fileRecord>[] = [];
          let total = 0,
            entries = 0,
            stopped = false;
          const fail = (error: Error) => {
            if (!stopped) {
              stopped = true;
              zip.close();
              reject(error);
            }
          };
          zip.on("error", fail);
          zip.on("end", () => {
            if (!stopped) resolvePromise(records);
          });
          zip.on("entry", (entry: yauzl.Entry) => {
            if (++entries > 2000)
              return fail(new Error("Archive trop volumineuse."));
            const path = entry.fileName;
            if (
              strictPaths &&
              (!strictPaths.includes(path) ||
                records.some((r) => r.sourceKey === path))
            )
              return fail(
                new Error("Fichier inattendu ou dupliqué dans le ZIP."),
              );
            if (
              path.startsWith("/") ||
              path.split("/").includes("..") ||
              // eslint-disable-next-line no-control-regex -- Reject control characters in archive paths.
              /[\x00-\x1f]/.test(path)
            )
              return fail(new Error("Chemin interdit dans le ZIP."));
            if (((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000)
              return fail(
                new Error("Les liens symboliques ne sont pas importés."),
              );
            if (
              path.endsWith("/") ||
              path
                .split("/")
                .some((p) => p.startsWith(".") || p === "__MACOSX") ||
              !allowed.test(path)
            ) {
              zip.readEntry();
              return;
            }
            total += entry.uncompressedSize;
            if (
              entry.uncompressedSize > MAX_FILE_SIZE ||
              total > totalBytes ||
              records.length >= 1000
            )
              return fail(
                new Error(
                  `Le ZIP dépasse les limites : 10 Mo par fichier, ${totalBytes / 1024 / 1024} Mo et 1 000 fichiers au total.`,
                ),
              );
            zip.openReadStream(entry, (error, stream) => {
              if (error || !stream)
                return fail(error || new Error("Flux ZIP absent."));
              const chunks: Buffer[] = [];
              let size = 0;
              stream.on("error", fail);
              stream.on("data", (chunk) => {
                size += chunk.length;
                if (size > MAX_FILE_SIZE) {
                  stream.destroy();
                  fail(new Error("Fichier décompressé trop volumineux."));
                } else chunks.push(chunk);
              });
              stream.on("end", () => {
                if (!stopped) {
                  const bytes = Buffer.concat(chunks);
                  if (crc32(bytes) !== entry.crc32)
                    return fail(
                      new Error("Archive ZIP corrompue : CRC invalide."),
                    );
                  records.push(fileRecord(path, bytes));
                  zip.readEntry();
                }
              });
            });
          });
          zip.readEntry();
        },
      );
    },
  );
}
