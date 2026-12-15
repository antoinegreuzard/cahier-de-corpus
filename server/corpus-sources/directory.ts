import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkedInventory,
  CorpusSourceError,
  requireSource,
  type CorpusSource,
  type CorpusSourceEntry,
} from "./source.ts";
import { safeCorpusPath } from "../corpus.ts";

function directoryEntry(path: string, stats: BigIntStats): CorpusSourceEntry {
  return {
    id: path,
    path,
    revision: [stats.dev, stats.ino, stats.mtimeNs, stats.ctimeNs].join(":"),
    modifiedAt: stats.mtime.toISOString(),
    mime: null,
    bytes: Number(stats.size),
  };
}

function isWithin(root: string, file: string) {
  const child = relative(root, file);
  return child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}

export function directorySource(
  directory: string,
  privateDirectory?: string,
): CorpusSource {
  const directoryPath = resolve(directory);
  async function checkedRoot() {
    const root = await realpath(directoryPath);
    if (privateDirectory) {
      const state = await realpath(privateDirectory);
      requireSource(
        !isWithin(root, state) && !isWithin(state, root),
        "CORPUS_SOURCE_OVERLAPS_DATA_DIRECTORY",
      );
    }
    return root;
  }

  return {
    kind: "directory",
    identity: directoryPath,
    async inventory() {
      try {
        const root = await checkedRoot();
        const entries: CorpusSourceEntry[] = [];
        async function walk(current: string, prefix: string) {
          requireSource(
            (await realpath(current)) === current && isWithin(root, current),
            "CORPUS_SOURCE_REQUIRES_REGULAR_FILES",
          );
          for await (const item of await opendir(current)) {
            const path = prefix + item.name;
            requireSource(safeCorpusPath(path), "CORPUS_SOURCE_INVALID_PATH");
            const fullPath = join(current, item.name);
            const stats = await lstat(fullPath, { bigint: true });
            if (stats.isDirectory()) await walk(fullPath, path + "/");
            else {
              requireSource(
                stats.isFile(),
                "CORPUS_SOURCE_REQUIRES_REGULAR_FILES",
              );
              requireSource(
                entries.length < 20_000,
                "CORPUS_SOURCE_TOO_MANY_FILES",
              );
              entries.push(directoryEntry(path, stats));
            }
          }
        }
        await walk(root, "");
        return checkedInventory(entries);
      } catch (error) {
        if (error instanceof CorpusSourceError) throw error;
        throw new CorpusSourceError("CORPUS_SOURCE_DIRECTORY_UNAVAILABLE");
      }
    },
    async open(entry) {
      requireSource(safeCorpusPath(entry.path), "CORPUS_SOURCE_INVALID_PATH");
      try {
        const root = await checkedRoot();
        const path = join(root, ...entry.path.split("/"));
        requireSource(
          isWithin(root, path) && (await realpath(path)) === path,
          "CORPUS_SOURCE_REQUIRES_REGULAR_FILES",
        );
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stats = await handle.stat({ bigint: true });
          const current = directoryEntry(entry.path, stats);
          requireSource(
            stats.isFile() &&
              current.revision === entry.revision &&
              current.bytes === entry.bytes &&
              (await realpath(path)) === path &&
              (process.platform !== "linux" ||
                (await realpath(`/proc/self/fd/${handle.fd}`)) === path),
            "CORPUS_SOURCE_CHANGED",
          );
          return handle.readableWebStream({
            autoClose: true,
          }) as unknown as ReadableStream<Uint8Array>;
        } catch (error) {
          await handle.close();
          throw error;
        }
      } catch (error) {
        if (error instanceof CorpusSourceError) throw error;
        throw new CorpusSourceError("CORPUS_SOURCE_DIRECTORY_UNAVAILABLE");
      }
    },
  };
}
