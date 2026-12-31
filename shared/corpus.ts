export const DEMO_CORPUS_FOLDER_ID = "00000000000000000000000000000001";
export const DEMO_CORPUS_FOLDER_PATH = "/Corpus";

export function isCorpusRoot(path: string) {
  return (
    path === "/" ||
    (path.length <= 2000 &&
      path.startsWith("/") &&
      // eslint-disable-next-line no-control-regex -- Root paths identify folders, never URL origins.
      !/[\\\u0000-\u001f\u007f]/.test(path) &&
      path
        .slice(1)
        .split("/")
        .every((segment) => segment && segment !== "." && segment !== ".."))
  );
}

export function corpusLinkRoots(value?: string) {
  const roots = value ? value.split(",").map((root) => root.trim()) : [];
  if (!roots.every(isCorpusRoot))
    throw new Error("CAHIER_CORPUS_LINK_ROOTS_INVALID");
  return [...new Set(roots)];
}

export const isRootArchive = (path: string) =>
  !path.includes("/") && /\.zip$/i.test(path);
export type CorpusFile = {
  libraryId: string;
  path: string;
  transportId: string;
  revision: string | null;
  bytes: number;
  modifiedAt: string | null;
  mime: string | null;
};
export type CorpusEntry = CorpusFile & { sha256: string; version: number };
export type CorpusManifest = {
  schema_version: 3;
  folder: { id: string; path: string };
  complete: true;
  files: CorpusFile[];
};
export type CorpusReceipt = {
  runId: string;
  completedAt: string;
  releaseAt: string;
  files: number;
  changed: number;
  published: false;
  replayed: boolean;
  notify: boolean;
};
export type CorpusStorageStatus = {
  fileBytes: number;
  fileLimit: number;
  storedBytes: number;
  reservedBytes: number;
  freeBytes: number;
  recoverableBytes: number;
  protectedBytes: number;
  databaseBytes?: number;
  databaseLimit?: number;
  lastPrune: { at: string; contents: number; bytes: number } | null;
  totalPruned: { contents: number; bytes: number };
  cleanup: {
    state: "idle" | "running" | "daily-quota" | "capacity";
    deficitBytes: number;
    targetDeficitBytes: number;
    retryAt: string | null;
    quotaCode: string | null;
  };
};
export function corpusUrl(path: string, snapshot = "") {
  return `/corpus?path=${encodeURIComponent(path)}${snapshot ? `&snapshot=${encodeURIComponent(snapshot)}` : ""}`;
}
/**
 * The same name may be written with composed (NFC) or decomposed (NFD) accents.
 * Links and stored paths keep the form they were written in: compare this one.
 */
export const composed = (path: string) => path.normalize("NFC");
// Resolve once, segment by segment. Never interpret a filename as a URL origin.
export function resolveCorpusLink(
  base: string,
  href: string,
  roots: readonly string[] = [],
) {
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("//")) return null;
  const hash = href.indexOf("#");
  let fragment = hash < 0 ? "" : href.slice(hash + 1);
  let raw = hash < 0 ? href : href.slice(0, hash);
  raw = raw.split("?")[0];
  try {
    raw = decodeURIComponent(raw);
    fragment = decodeURIComponent(fragment);
  } catch {
    return null;
  }
  if (!raw) return { path: base, fragment };
  if (raw.startsWith("//")) return null;
  const target = composed(raw);
  const root = roots.reduce<string | undefined>((match, candidate) => {
    const folder = composed(candidate);
    const matches =
      target === folder ||
      target.startsWith(folder === "/" ? "/" : `${folder}/`);
    return matches && (!match || folder.length > composed(match).length)
      ? candidate
      : match;
  }, undefined);
  if (root)
    raw = raw
      .split("/")
      .slice(root === "/" ? 1 : root.split("/").length)
      .join("/");
  else if (raw.startsWith("/")) return null;
  const parts = root ? [] : base.split("/").slice(0, -1);
  const directory = /\/$|(^|\/)\.\.?$/.test(raw);
  for (const p of raw.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(p);
  }
  return {
    path: parts.join("/") + (directory && parts.length ? "/" : ""),
    fragment,
  };
}
