import { corpusUrl } from "../../shared/corpus.ts";
import {
  DOCX_PREVIEW_BYTES,
  TEXT_PREVIEW_BYTES,
  previewKind,
} from "../../shared/file-preview.ts";
import {
  fileFormat,
  fold,
  folderOf,
  searchOptions,
  type IndexStatus,
  type Relations,
} from "../../shared/search.ts";
import type {
  CatalogDocument,
  PublicationItem,
  PublicationSummary,
} from "../../shared/types.ts";
import { blobKey, type CorpusBlobs } from "../corpus-blobs.ts";
import {
  boundedBody,
  corpusMime,
  htmlHeaders,
  renderCorpusHtml,
} from "../corpus-reader.ts";
import { inspectCorpusZip } from "../corpus-zip.ts";
import { requireCorpus, sha } from "../corpus.ts";
import {
  compareCatalogDocuments,
  documentCategory,
} from "../document-catalog.ts";
import { DOCUMENT_LINK_LIMIT, resolveDocumentLink } from "../document-links.ts";
import { docxPreview, textPreview } from "../file-preview.ts";
import type { SqlDatabase } from "../portable-db/database.ts";
import { localDate } from "../schedule.ts";
import {
  indexablePath,
  portableFile,
  PORTABLE_INDEX_EXTENSIONS,
  PORTABLE_INDEX_LIMIT,
  terms,
  type portableCorpus,
} from "./corpus.ts";
import { setting, type PortableEntry, type PortableRun } from "./schema.ts";

const integer = (
  query: URLSearchParams,
  name: string,
  fallback: number,
  max: number,
) => {
  const value = Number(query.get(name) || fallback);
  requireCorpus(
    Number.isInteger(value) && value >= 0 && value <= max,
    "INVALID_PAGINATION",
  );
  return value;
};
const sequence = (a: string, b: string) =>
  a.localeCompare(b, "fr", { numeric: true });
const filenameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const withAttachment = (filename: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
const indexablePatterns = PORTABLE_INDEX_EXTENSIONS.map(
  (extension) => `%${extension}`,
);
const indexableFilter = indexablePatterns
  .map(() => "LOWER(e.path) LIKE ?")
  .join(" OR ");

function parseRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  const from = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const to =
    match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from <= to
    ? { offset: from, length: to - from + 1 }
    : null;
}

export function portableReading(
  db: SqlDatabase,
  corpus: ReturnType<typeof portableCorpus>,
) {
  async function snapshot(id?: string | null) {
    const key = id || (await setting(db, "published"));
    if (!key) return { run: null, entries: [] as PortableEntry[] };
    const run = await corpus.run(key);
    requireCorpus(run?.stage === "published", "CORPUS_NOT_PUBLISHED");
    return { run, entries: await corpus.rows(run.id) };
  }
  async function matchingText(run: string, q: string) {
    const tokens = terms(q).map(sha);
    if (!tokens.length) return new Map<string, string>();
    const rows = await db.query<{ path: string; body: string }>(
      `SELECT e.path,s.body FROM cahier_entries e JOIN cahier_search s ON s.content_hash=e.content_hash
      WHERE e.run_id=? AND e.content_hash IN (SELECT t.content_hash FROM cahier_terms t WHERE t.term_hash IN (${tokens.map(() => "?").join(",")}) GROUP BY t.content_hash HAVING COUNT(*)=?) LIMIT 2001`,
      [run, ...tokens, tokens.length],
    );
    return new Map(
      rows.map(({ path, body }) => {
        const position = Math.max(
          0,
          fold(body).indexOf(fold(q.split(/\s+/)[0] || "")) - 40,
        );
        return [path, body.slice(position, position + 150)];
      }),
    );
  }
  async function indexStatus(id?: string): Promise<IndexStatus> {
    const key = id || (await setting(db, "published"));
    const counts = key
      ? (
          await db.query<{
            total: number;
            indexed_count: number;
            partial_count: number;
            bytes: number;
          }>(
            `SELECT COUNT(*) total,COUNT(DISTINCT indexed_hash) indexed_count,
        COUNT(DISTINCT CASE WHEN byte_count>? THEN indexed_hash END) partial_count,
        COALESCE(SUM(byte_count),0) bytes
      FROM (
        SELECT e.byte_count,CASE WHEN ${indexableFilter} THEN s.content_hash END indexed_hash
        FROM cahier_entries e LEFT JOIN cahier_search s ON s.content_hash=e.content_hash WHERE e.run_id=?
      ) indexed_entries`,
            [PORTABLE_INDEX_LIMIT, ...indexablePatterns, key],
          )
        )[0]
      : undefined;
    return {
      enabled: true,
      snapshot: key || null,
      total: Number(counts?.total || 0),
      cursor: Number(counts?.total || 0),
      indexed: Number(counts?.indexed_count || 0),
      partial: Number(counts?.partial_count || 0),
      bytes: Number(counts?.bytes || 0),
      paused: "",
      day: "",
      reads: 0,
      writes: 0,
      complete: Boolean(key),
      snapshotCurrent: Boolean(key),
      limits: {
        fileBytes: PORTABLE_INDEX_LIMIT,
        textBytes: 384 * 1024 * 1024,
        dailyReads: 100000,
        dailyWrites: 20000,
      },
    };
  }
  async function matchingFiles(query: URLSearchParams, documentMode = false) {
    const { run, entries } = await snapshot(query.get("snapshot"));
    const options = searchOptions(query);
    const prefix = documentMode ? options.folder : query.get("prefix") || "";
    const q = (query.get("q") || "").slice(0, 300);
    const content =
      options.scope === "content" && run
        ? await matchingText(run.id, q)
        : undefined;
    const within = entries
      .map(portableFile)
      .filter((entry) => entry.path.startsWith(prefix));
    const category = query.get("category");
    const files = within.filter(
      (entry) =>
        (!category ||
          documentCategory(
            documentMode ? filenameOf(entry.path) : entry.path,
          ) === category) &&
        (!options.format || fileFormat(entry.path) === options.format) &&
        (q
          ? content
            ? content.has(entry.path)
            : fold(entry.path).includes(fold(q))
          : documentMode ||
            options.format ||
            !entry.path.slice(prefix.length).includes("/")),
    );
    const folders = documentMode
      ? [
          ...new Set(
            entries.map((entry) => folderOf(entry.path)).filter(Boolean),
          ),
        ].sort(sequence)
      : q || options.format
        ? []
        : [
            ...new Set(
              within
                .map((entry) => entry.path.slice(prefix.length))
                .filter((path) => path.includes("/"))
                .map((path) => prefix + path.split("/")[0] + "/"),
            ),
          ].sort(sequence);
    return {
      run,
      files,
      content,
      sort: options.sort,
      folders,
      corpusTotal: entries.length,
      formats: [
        ...new Set(
          (documentMode ? entries : within).map(({ path }) => fileFormat(path)),
        ),
      ].sort(),
      ...(content
        ? { index: await indexStatus(run?.id), capped: content.size > 2000 }
        : {}),
    };
  }
  function card(
    file: ReturnType<typeof portableFile>,
    run: PortableRun,
    snippet?: string,
  ): CatalogDocument {
    const filename = filenameOf(file.path);
    return {
      id: sha(`library/${file.libraryId}`).slice(0, 24),
      filename,
      title: filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
      excerpt: snippet || file.path,
      path: file.path,
      href: corpusUrl(file.path, run.id),
      category: documentCategory(filename),
      version: file.version,
      source_date: null,
      imported_at: run.created_at,
      modifiedAt: file.modifiedAt,
      bytes: file.bytes,
    };
  }
  async function catalog(query: URLSearchParams) {
    const offset = integer(query, "offset", 0, 20000);
    const limit = integer(query, "limit", 100, 100) || 24;
    const { run, files, content, sort, ...metadata } =
      await matchingFiles(query);
    files.sort(
      (a, b) =>
        (sort === "size"
          ? b.bytes - a.bytes
          : sort === "recent"
            ? (Date.parse(b.modifiedAt || "") || 0) -
              (Date.parse(a.modifiedAt || "") || 0)
            : 0) || sequence(a.path, b.path),
    );
    return {
      ...metadata,
      total: files.length,
      snapshot: run?.id || null,
      files: files.slice(offset, offset + limit).map((file) => ({
        ...file,
        ...(content?.has(file.path) ? { snippet: content.get(file.path) } : {}),
      })),
    };
  }
  async function documentCatalog(
    query: URLSearchParams,
    notes: CatalogDocument[],
  ) {
    const offset = integer(query, "offset", 0, 20000);
    const limit = integer(query, "limit", 24, 100) || 24;
    const { run, files, content, sort, ...metadata } = await matchingFiles(
      query,
      true,
    );
    const entries = [
      ...(run
        ? files.map((file) => ({
            path: file.path,
            bytes: file.bytes,
            modifiedAt: file.modifiedAt,
            imported_at: run.created_at,
            file,
            run,
          }))
        : []),
      ...notes,
    ];
    entries.sort((a, b) => compareCatalogDocuments(a, b, sort));
    return {
      ...metadata,
      total: entries.length,
      corpus: Boolean(run),
      documents: entries
        .slice(offset, offset + limit)
        .map((entry) =>
          "file" in entry
            ? card(entry.file, entry.run, content?.get(entry.path))
            : entry,
        ),
    };
  }
  function snapshotBlobs(entries: PortableEntry[]): CorpusBlobs {
    const keys = new Map(
      entries.map((entry) => [blobKey(entry.content_hash!), entry]),
    );
    return {
      async get(key, range) {
        const row = keys.get(key);
        const body = row?.storage_key
          ? await corpus.storage.open(row.storage_key, range)
          : null;
        return body
          ? { body, size: range?.length ?? Number(row!.byte_count) }
          : null;
      },
    };
  }
  async function inspectArchive(
    row: PortableEntry,
    member?: string,
    limit?: number,
  ) {
    const release = await corpus.storage.pin(row.storage_key!);
    requireCorpus(release, "ARCHIVE_UNAVAILABLE");
    try {
      return await inspectCorpusZip(
        { blobs: snapshotBlobs([row]) },
        { bytes: Number(row.byte_count), sha256: row.content_hash! },
        member,
        limit,
      );
    } finally {
      await release();
    }
  }
  async function fileContext(query: URLSearchParams) {
    const { run, entries } = await snapshot(query.get("snapshot"));
    const path = query.get("path") || "";
    const row = entries.find((entry) => entry.path === path);
    requireCorpus(run && row, "CORPUS_FILE_NOT_FOUND");
    const file = portableFile(row);
    const member = query.get("member");
    const access = {
      blobs: snapshotBlobs(entries),
      corpus: {
        find(path: string) {
          const result = entries.find((entry) => entry.path === path);
          return result ? portableFile(result) : null;
        },
      },
    };
    return {
      path,
      row,
      file,
      run,
      entries,
      member,
      access,
    };
  }
  async function info(context: Awaited<ReturnType<typeof fileContext>>) {
    const { file, path, run, row, entries, member } = context;
    const members = member ? (await inspectArchive(row)).members : undefined;
    const item = member
      ? members!.find((item) => item.path === member)
      : undefined;
    if (member) requireCorpus(item, "ARCHIVE_MEMBER_NOT_FOUND");
    const siblings = (members || entries)
      .filter((entry) => folderOf(entry.path) === folderOf(member || path))
      .sort((a, b) => sequence(a.path, b.path));
    const at = siblings.findIndex((entry) => entry.path === (member || path));
    const revisions = member
      ? []
      : await db.query<{ snapshot: string; path: string; version: number }>(
          `SELECT e.run_id snapshot,e.path,e.version_no version FROM cahier_entries e JOIN cahier_runs r ON r.id=e.run_id
      JOIN cahier_corpus_objects o ON o.storage_key=e.storage_key AND o.state='ready'
      WHERE e.file_id=? AND r.stage='published' ORDER BY r.created_at DESC,r.id DESC`,
          [file.libraryId],
        );
    const seen = new Set<number>();
    return {
      ...file,
      path: member || path,
      bytes: item?.bytes ?? file.bytes,
      mime: corpusMime(member || path),
      snapshot: run.id,
      ...(member
        ? { archivePath: path }
        : { legacyId: sha(`library/${file.libraryId}`).slice(0, 24) }),
      history: revisions.filter(({ version }) => {
        const unique = !seen.has(version);
        seen.add(version);
        return unique;
      }),
      neighbors: {
        previous: siblings[at - 1]?.path || null,
        next: siblings[at + 1]?.path || null,
      },
    };
  }
  async function file(request: Request, query: URLSearchParams) {
    const context = await fileContext(query);
    const { path, file, member, run, row, access } = context;
    const target = member || path;
    const mime = corpusMime(target);
    const mode = query.get("mode") || "info";
    if (mode === "info") return info(context);
    if (mode === "members" || member)
      requireCorpus(corpusMime(path) === "application/zip", "NOT_ARCHIVE");
    if (mode === "members") return inspectArchive(row);
    if (
      mode === "html" &&
      (request.headers.get("sec-fetch-dest") !== "iframe" ||
        request.headers.get("sec-fetch-site") !== "same-origin")
    )
      return new Response(null, {
        status: 303,
        headers: {
          Location:
            corpusUrl(path, run.id) +
            (member ? `&member=${encodeURIComponent(member)}` : ""),
          Vary: "Sec-Fetch-Dest, Sec-Fetch-Site",
        },
      });
    if (mode === "html") requireCorpus(mime === "text/html", "NOT_HTML");
    const preview = previewKind(target);
    if (mode === "preview")
      requireCorpus(preview !== "binary", "NO_FILE_PREVIEW");
    const limit =
      mode === "preview"
        ? preview === "docx"
          ? DOCX_PREVIEW_BYTES
          : TEXT_PREVIEW_BYTES
        : 24 * 1024 * 1024;
    if (
      mode === "preview" &&
      preview === "docx" &&
      !member &&
      file.bytes > limit
    )
      return {
        kind: "unavailable",
        reason:
          "Ce DOCX dépasse la limite d’aperçu. Téléchargez l’original pour le consulter.",
      };
    const content = member
      ? (await inspectArchive(row, member, limit)).content
      : undefined;
    if (member) requireCorpus(content, "ARCHIVE_MEMBER_NOT_FOUND");
    if (["text", "html", "preview"].includes(mode)) {
      let data = content;
      if (!data) {
        const range =
          mode === "preview" && file.bytes > limit
            ? { offset: 0, length: limit }
            : undefined;
        const object = await corpus.storage.open(row.storage_key!, range);
        requireCorpus(object, "ORIGINAL_UNAVAILABLE");
        data = await boundedBody(object, limit);
      }
      if (mode === "preview")
        return preview === "docx"
          ? docxPreview(data)
          : textPreview(data, !member && file.bytes > limit);
      if (mode === "text") return { body: data.toString("utf8") };
      const html = await renderCorpusHtml(
        data.toString("utf8"),
        target,
        run.id,
        access,
        member
          ? async (resource) => {
              const { content: bytes } = await inspectArchive(row, resource);
              return bytes ? { bytes, mime: corpusMime(resource) } : null;
            }
          : undefined,
      );
      return new Response(html, {
        headers: { ...htmlHeaders, Vary: "Sec-Fetch-Dest, Sec-Fetch-Site" },
      });
    }
    const size = content?.length ?? file.bytes;
    const requested = request.headers.get("range");
    const range = requested ? parseRange(requested, size) : null;
    if (requested && !range)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });
    const payload = content
      ? new Uint8Array(
          range
            ? content.subarray(range.offset, range.offset + range.length)
            : content,
        )
      : await corpus.storage.open(row.storage_key!, range || undefined);
    requireCorpus(payload, "ORIGINAL_UNAVAILABLE");
    const inline =
      mode === "view" &&
      /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(mime);
    return new Response(payload, {
      status: range ? 206 : 200,
      headers: {
        "Content-Type": mime,
        "Content-Disposition": withAttachment(
          target.split("/").at(-1)!,
        ).replace(/^attachment/, inline ? "inline" : "attachment"),
        "Content-Security-Policy":
          "sandbox; default-src 'none'; frame-ancestors 'self'",
        "X-Frame-Options": "SAMEORIGIN",
        "Accept-Ranges": "bytes",
        "Content-Length": String(range?.length ?? size),
        ...(range
          ? {
              "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`,
            }
          : {}),
      },
    });
  }
  async function locate(query: URLSearchParams) {
    const { entries } = await snapshot(query.get("snapshot"));
    const path = query.get("path") || "";
    const folder = folderOf(path);
    const offset = integer(query, "offset", 0, 20000);
    const archives = entries.filter(
      (entry) =>
        folderOf(entry.path) === folder && fileFormat(entry.path) === "zip",
    );
    const name = path.slice(folder.length);
    const matches = [];
    let unreadable = 0;
    for (const archive of archives.slice(offset, offset + 5)) {
      try {
        const { members } = await inspectArchive(archive);
        if (members.some(({ path }) => path === name))
          matches.push({ archivePath: archive.path, member: name });
      } catch {
        unreadable++;
      }
    }
    return {
      matches,
      unreadable,
      nextOffset: offset + 5 < archives.length ? offset + 5 : null,
    };
  }
  async function relations(
    query: URLSearchParams,
  ): Promise<Relations & { index: IndexStatus }> {
    const { run, path, file, entries } = await fileContext(query);
    const [indexed, references, backlinks] = await Promise.all([
      db.query("SELECT content_hash FROM cahier_search WHERE content_hash=?", [
        file.sha256,
      ]),
      db.query<{ href: string }>(
        "SELECT href FROM cahier_links WHERE content_hash=? AND kind=? ORDER BY link_hash",
        [file.sha256, Number(/\.html?$/i.test(path))],
      ),
      db.query<{ path: string; href: string }>(
        `SELECT e.path,l.href FROM cahier_entries e JOIN cahier_links l ON l.content_hash=e.content_hash
        AND l.kind=CASE WHEN lower(e.path) LIKE '%.html' OR lower(e.path) LIKE '%.htm' THEN 1 ELSE 0 END
        WHERE e.run_id=? AND e.path_hash<>? ORDER BY e.path_hash,l.link_hash LIMIT 5001`,
        [run.id, sha(path)],
      ),
    ]);
    const targets = new Set(entries.map((entry) => entry.path));
    const resolved = references.flatMap(({ href }) => {
      const ref = resolveDocumentLink(path, href);
      return ref ? [ref] : [];
    });
    const historical = resolved.flatMap(({ path, snapshot }) =>
      snapshot && snapshot !== run.id ? [[snapshot, sha(path)]] : [],
    );
    const historicalTargets = new Map<
      string,
      Relations["outgoing"][number]["state"]
    >();
    // Two bindings per reference. Stay under the Worker SQLite limit.
    for (let offset = 0; offset < historical.length; offset += 40) {
      const batch = historical.slice(offset, offset + 40);
      const rows = await db.query<{
        run_id: string;
        path_hash: string;
        storage_key: string | null;
        object_state: string | null;
      }>(
        `SELECT e.run_id,e.path_hash,e.storage_key,o.state AS object_state
         FROM cahier_entries e JOIN cahier_runs r ON r.id=e.run_id
         LEFT JOIN cahier_corpus_objects o ON o.storage_key=e.storage_key
         WHERE r.stage='published' AND (${batch.map(() => "(e.run_id=? AND e.path_hash=?)").join(" OR ")})`,
        batch.flat(),
      );
      for (const { run_id, path_hash, storage_key, object_state } of rows)
        historicalTargets.set(
          JSON.stringify([run_id, path_hash]),
          object_state === "ready"
            ? "available"
            : storage_key && !object_state
              ? "pruned"
              : "unavailable",
        );
    }
    const outgoing: Relations["outgoing"] = resolved.map((ref) => {
      const targetSnapshot = ref.snapshot || run.id;
      const state =
        targetSnapshot === run.id
          ? targets.has(ref.path)
            ? "available"
            : "missing"
          : (historicalTargets.get(
              JSON.stringify([targetSnapshot, sha(ref.path)]),
            ) ?? "missing");
      return {
        ...ref,
        href:
          corpusUrl(ref.path, targetSnapshot) +
          (ref.member ? `&member=${encodeURIComponent(ref.member)}` : "") +
          (ref.fragment ? `&fragment=${encodeURIComponent(ref.fragment)}` : ""),
        state,
      };
    });
    const incoming = [
      ...new Set(
        backlinks
          .filter((entry) => {
            const ref = resolveDocumentLink(entry.path, entry.href);
            return (
              ref?.path === path && (!ref.snapshot || ref.snapshot === run.id)
            );
          })
          .map(({ path }) => path),
      ),
    ];
    const analyzed = indexed.length > 0 && indexablePath(path);
    const textLimited = analyzed && file.bytes > PORTABLE_INDEX_LIMIT;
    const linkLimited = analyzed && references.length >= DOCUMENT_LINK_LIMIT;
    const coverage: NonNullable<Relations["coverage"]> = {
      outgoing: [],
      incoming: [],
      index: await indexStatus(run.id),
    };
    if (!analyzed)
      coverage.outgoing.push(
        indexablePath(path) ? "not-analyzed" : "unsupported-format",
      );
    if (textLimited) coverage.outgoing.push("text-limit");
    if (linkLimited) coverage.outgoing.push("link-limit");
    if (incoming.length > 100) coverage.incoming.push("mentions-limit");
    if (backlinks.length > 5000) coverage.incoming.push("scan-limit");
    return {
      snapshot: run.id,
      outgoing,
      incoming: incoming
        .slice(0, 100)
        .map((path) => ({ path, href: corpusUrl(path, run.id) })),
      analyzed,
      partial: textLimited || linkLimited,
      incomingPartial: coverage.incoming.length > 0,
      index: coverage.index,
      coverage,
    };
  }
  async function publication(run: PortableRun) {
    const files = await corpus.rows(run.id);
    let base = run.base_id ? await corpus.run(run.base_id) : undefined;
    while (base?.published_at === run.published_at && base)
      base = base.base_id ? await corpus.run(base.base_id) : undefined;
    const before = new Map(
      (base ? await corpus.rows(base.id) : []).map((entry) => [
        entry.file_id,
        entry,
      ]),
    );
    const items: PublicationItem[] = [];
    for (const entry of files) {
      const older = before.get(entry.file_id);
      before.delete(entry.file_id);
      if (
        older?.content_hash === entry.content_hash &&
        older?.path === entry.path
      )
        continue;
      items.push({
        id: entry.file_id,
        title: entry.path.split("/").at(-1)!,
        path: entry.path,
        kind: older ? "updated" : "added",
        version: entry.version_no,
        previousVersion: older?.version_no ?? null,
        href: corpusUrl(entry.path, run.id),
      });
    }
    for (const older of before.values())
      items.push({
        id: older.file_id,
        title: older.path.split("/").at(-1)!,
        path: older.path,
        kind: "removed",
        version: older.version_no,
        previousVersion: older.version_no,
        href: corpusUrl(older.path, base!.id),
      });
    return { items, count: files.length };
  }
  async function publications(keep = "") {
    const runs = await db.query<PortableRun>(
      "SELECT * FROM cahier_runs WHERE stage='published' ORDER BY published_at DESC,created_at DESC,id DESC",
    );
    const releases = new Map<string, PortableRun>();
    for (const run of runs)
      if (!releases.has(run.published_at!))
        releases.set(run.published_at!, run);
    const entries: PublicationSummary[] = [];
    for (const run of releases.values()) {
      if (keep && keep !== run.id) continue;
      const { items, count } = await publication(run);
      if (!items.length) continue;
      entries.push({
        id: run.id,
        date: localDate(new Date(run.published_at!)),
        created_at: run.published_at!,
        source: "corpus",
        mode: "corpus",
        files: count,
        added: items.filter(({ kind }) => kind === "added").length,
        updated: items.filter(({ kind }) => kind === "updated").length,
        removed: items.filter(({ kind }) => kind === "removed").length,
        preview: items.slice(0, 6).map(({ path }) => path),
        href: corpusUrl("", run.id),
      });
    }
    return entries;
  }
  async function publicationDetails(id: string, offset: number) {
    const run = await corpus.run(id);
    requireCorpus(run?.stage === "published", "PUBLICATION_NOT_FOUND");
    const { items } = await publication(run);
    return { items: items.slice(offset, offset + 50), total: items.length };
  }
  async function home() {
    const { entries, run } = await snapshot();
    return run ? entries.map((row) => card(portableFile(row), run)) : [];
  }
  return {
    catalog,
    documentCatalog,
    indexStatus,
    file,
    locate,
    relations,
    publications,
    publicationDetails,
    home,
  };
}
