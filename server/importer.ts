import yauzl from "yauzl";
import { constants, type BigIntStats } from "node:fs";
import {
  access,
  open,
  readdir,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { crc32 } from "node:zlib";
import { FILE_IMPORT_ORIGIN } from "../shared/branding.ts";
import { MAX_FILE_SIZE } from "./archive.ts";

const allowed = /\.(md|markdown|txt|csv|json|pdf|html?|png|jpe?g|webp|svg)$/i;
const readChunkSize = 64 * 1024;
const symbolicLinkError = "Les liens symboliques ne sont pas importés.";
const descriptorDirectory = "/proc/self/fd";
const unsupportedDirectoryImport =
  "L’import depuis un dossier exige Linux et un accès à /proc/self/fd. Utilisez une archive ZIP ou un export JSON.";

function isWithin(root: string, file: string) {
  const child = relative(root, file);
  return child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino;
}

function descriptorPath(handle: FileHandle) {
  return `${descriptorDirectory}/${handle.fd}`;
}

async function openWithoutLinks(path: string, flags: number) {
  try {
    return await open(path, flags | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP")
      throw new Error(symbolicLinkError, { cause: error });
    throw error;
  }
}

async function readOpenedFile(handle: FileHandle) {
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const chunk = Buffer.allocUnsafe(
      Math.min(readChunkSize, MAX_FILE_SIZE + 1 - size),
    );
    const { bytesRead } = await handle.read(chunk);
    if (!bytesRead) return Buffer.concat(chunks, size);
    size += bytesRead;
    if (size > MAX_FILE_SIZE) throw new Error("Un document dépasse 10 Mo.");
    chunks.push(chunk.subarray(0, bytesRead));
  }
}

async function readRegularFile(root: string, path: string, sourcePath: string) {
  const handle = await openWithoutLinks(
    sourcePath,
    constants.O_RDONLY | constants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error(symbolicLinkError);
    const resolved = await realpath(path);
    if (
      resolved !== path ||
      !isWithin(root, resolved) ||
      (await realpath(descriptorPath(handle))) !== path
    )
      throw new Error(symbolicLinkError);
    const bytes = await readOpenedFile(handle);
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || !sameFile(before, after))
      throw new Error("Le document a changé pendant son import.");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function openDirectory(path: string, sourcePath: string) {
  const handle = await openWithoutLinks(
    sourcePath,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NONBLOCK,
  );
  try {
    const stats = await handle.stat();
    if (
      !stats.isDirectory() ||
      (await realpath(descriptorPath(handle))) !== path
    )
      throw new Error(symbolicLinkError);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function fileRecord(
  filename: string,
  bytes: Buffer,
  origin = FILE_IMPORT_ORIGIN,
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
  if (process.platform !== "linux") throw new Error(unsupportedDirectoryImport);
  try {
    await access(descriptorDirectory, constants.X_OK);
  } catch (error) {
    throw new Error(unsupportedDirectoryImport, { cause: error });
  }
  const root = await realpath(directory);
  const records: ReturnType<typeof fileRecord>[] = [];
  let total = 0;
  async function visit(path: string, directoryHandle: FileHandle) {
    const sourcePath = descriptorPath(directoryHandle);
    if (!isWithin(root, path)) throw new Error(symbolicLinkError);
    for (const entry of await readdir(sourcePath, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = resolve(path, entry.name);
      const sourceFull = resolve(sourcePath, entry.name);
      if (entry.isSymbolicLink()) throw new Error(symbolicLinkError);
      if (entry.isDirectory()) {
        const child = await openDirectory(full, sourceFull);
        try {
          await visit(full, child);
        } finally {
          await child.close();
        }
        continue;
      }
      if (!entry.isFile() || !allowed.test(entry.name)) continue;
      const bytes = await readRegularFile(root, full, sourceFull);
      total += bytes.length;
      if (total > 100 * 1024 * 1024 || records.length >= 1000)
        throw new Error("Le dossier dépasse 100 Mo ou 1 000 fichiers.");
      records.push(
        fileRecord(relative(root, full).split(sep).join("/"), bytes),
      );
    }
  }
  const rootHandle = await openDirectory(root, root);
  try {
    await visit(root, rootHandle);
  } finally {
    await rootHandle.close();
  }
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
