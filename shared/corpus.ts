export const CORPUS_FOLDER = "00000000000000000000000000000001";
export const LEGACY_WORK_FOLDER_NAME = "Lettre Maria";
export const LEGACY_WORK_FOLDER_PATH = `/${LEGACY_WORK_FOLDER_NAME}` as const;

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
  folder: { id: string; path: typeof LEGACY_WORK_FOLDER_PATH };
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
// Resolve once, segment by segment. Never interpret a filename as a URL origin.
export function resolveCorpusLink(base: string, href: string) {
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
  const rooted =
    raw === LEGACY_WORK_FOLDER_PATH ||
    raw.startsWith(`${LEGACY_WORK_FOLDER_PATH}/`);
  if (rooted) raw = raw.slice(LEGACY_WORK_FOLDER_PATH.length + 1);
  else if (raw.startsWith("/")) return null;
  const parts = rooted ? [] : base.split("/").slice(0, -1);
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
