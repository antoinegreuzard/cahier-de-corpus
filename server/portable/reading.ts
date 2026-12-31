import { comparePaths } from "../../shared/collation.ts";
import { composed, corpusUrl } from "../../shared/corpus.ts";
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
import type { CatalogDocument } from "../../shared/types.ts";
import { blobKey, type CorpusBlobs } from "../corpus-blobs.ts";
import {
  boundedBody,
  corpusMime,
  htmlHeaders,
  renderCorpusHtml,
  ARCHIVE_RESOURCE_BYTES,
} from "../corpus-reader.ts";
import {
  archiveMember,
  inspectCorpusZip,
  openCorpusZip,
} from "../corpus-zip.ts";
import { requireCorpus, sha } from "../corpus.ts";
import {
  compareCatalogDocuments,
  documentCategory,
} from "../document-catalog.ts";
import { DOCUMENT_LINK_LIMIT, resolveDocumentLink } from "../document-links.ts";
import { docxPreview, textPreview } from "../file-preview.ts";
import type { SqlDatabase } from "../portable-db/database.ts";
import { decodeText } from "../text-encoding.ts";
import { portableFile, type portableCorpus } from "./corpus.ts";
import { setting, type PortableEntry, type PortableRun } from "./schema.ts";
import {
  indexablePath,
  portableIndexKind,
  PORTABLE_INDEX_EXTENSIONS,
  PORTABLE_INDEX_LIMIT,
  terms,
} from "./search-index.ts";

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
const filenameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const titleOf = (filename: string) =>
  filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
const withAttachment = (filename: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
const indexableFilter = PORTABLE_INDEX_EXTENSIONS.map(
  (extension) => `LOWER(e.path) LIKE '%${extension}'`,
).join(" OR ");
const indexKind =
  "CASE WHEN LOWER(e.path) LIKE '%.html' OR LOWER(e.path) LIKE '%.htm' THEN 1 ELSE 0 END";
const searchBodies = `LEFT JOIN cahier_search_bodies s ON s.content_hash=e.content_hash AND s.kind=${indexKind}
  LEFT JOIN cahier_search legacy ON legacy.content_hash=e.content_hash AND s.kind IS NULL`;
const damaged = `EXISTS (SELECT 1 FROM cahier_search_partial p
  WHERE p.content_hash=e.content_hash AND p.kind=${indexKind})`;
const searchHitLimit = 2000;
const snippetBatchSize = 32;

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
  linkRoots: readonly string[] = [],
) {
  async function publishedRun(id?: string | null) {
    const key = id || (await setting(db, "published"));
    if (!key) return null;
    const run = await corpus.run(key);
    requireCorpus(run?.stage === "published", "CORPUS_NOT_PUBLISHED");
    return run;
  }
  async function snapshot(id?: string | null) {
    const run = await publishedRun(id);
    return { run, entries: run ? await corpus.rows(run.id) : [] };
  }
  async function matchingPaths(run: string, q: string) {
    const tokens = terms(q).map(sha);
    if (!tokens.length) return [];
    // A long query may have more distinct tokens than Durable SQLite bindings.
    const useJson = db.dialect === "sqlite";
    const placeholders = useJson
      ? "SELECT value FROM json_each(?)"
      : tokens.map(() => "?").join(",");
    return db.query<{ path: string }>(
      `WITH matches AS (
        SELECT content_hash,kind FROM (
          SELECT term_hash,content_hash,kind FROM cahier_search_terms
          UNION ALL SELECT term_hash,content_hash,-1 AS kind FROM cahier_terms
        ) search_terms WHERE term_hash IN (${placeholders})
        GROUP BY content_hash,kind HAVING COUNT(*)=?
      )
      SELECT e.path FROM cahier_entries e
      ${searchBodies}
      JOIN matches m ON m.content_hash=COALESCE(s.content_hash,legacy.content_hash) AND m.kind=COALESCE(s.kind,-1)
      WHERE e.run_id=? AND (${indexableFilter})
      ORDER BY e.file_id LIMIT ${searchHitLimit + 1}`,
      [...(useJson ? [JSON.stringify(tokens)] : tokens), tokens.length, run],
    );
  }
  async function pageSnippets(
    run: PortableRun | null,
    q: string,
    matches: ReadonlySet<string> | undefined,
    paths: string[],
  ) {
    const snippets = new Map<string, string>();
    if (!run || !matches?.size) return snippets;
    const hits = paths.filter((path) => matches.has(path));
    const term = fold(q.split(/\s+/)[0] || "");
    for (let offset = 0; offset < hits.length; offset += snippetBatchSize) {
      const batch = hits.slice(offset, offset + snippetBatchSize);
      const rows = await db.query<{ path: string; body: string | null }>(
        `SELECT e.path,COALESCE(s.body,legacy.body) body FROM cahier_entries e
        ${searchBodies}
        WHERE e.run_id=? AND e.path_hash IN (${batch.map(() => "?").join(",")})`,
        [run.id, ...batch.map(sha)],
      );
      for (const { path, body } of rows) {
        if (body === null) continue;
        const position = Math.max(0, fold(body).indexOf(term) - 40);
        snippets.set(path, body.slice(position, position + 150));
      }
    }
    return snippets;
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
            `SELECT COUNT(*) total,
        COUNT(DISTINCT CASE WHEN kind=0 THEN indexed_hash END) +
        COUNT(DISTINCT CASE WHEN kind=1 THEN indexed_hash END) indexed_count,
        COUNT(DISTINCT CASE WHEN kind=0 AND (byte_count>? OR damaged=1) THEN indexed_hash END) +
        COUNT(DISTINCT CASE WHEN kind=1 AND (byte_count>? OR damaged=1) THEN indexed_hash END) partial_count,
        COALESCE(SUM(byte_count),0) bytes
      FROM (
        SELECT e.byte_count,${indexKind} kind,CASE WHEN ${damaged} THEN 1 ELSE 0 END damaged,
          CASE WHEN ${indexableFilter} THEN COALESCE(s.content_hash,legacy.content_hash) END indexed_hash
        FROM cahier_entries e ${searchBodies} WHERE e.run_id=?
      ) indexed_entries`,
            [PORTABLE_INDEX_LIMIT, PORTABLE_INDEX_LIMIT, key],
          )
        )[0]
      : undefined;
    return {
      enabled: true,
      mode: "ingest",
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
      },
    };
  }
  async function matchingFiles(query: URLSearchParams, documentMode = false) {
    const { run, entries } = await snapshot(query.get("snapshot"));
    const options = searchOptions(query);
    const prefix = composed(
      documentMode ? options.folder : query.get("prefix") || "",
    );
    const q = (query.get("q") || "").slice(0, 300);
    const search = fold(q);
    const matches =
      options.scope === "content" && run
        ? await matchingPaths(run.id, q)
        : undefined;
    const content =
      matches &&
      new Set(matches.slice(0, searchHitLimit).map(({ path }) => path));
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
            : fold(
                documentMode
                  ? `${titleOf(filenameOf(entry.path))} ${entry.path}`
                  : entry.path,
              ).includes(search)
          : documentMode ||
            options.format ||
            !entry.path.slice(prefix.length).includes("/")),
    );
    const folders = documentMode
      ? [
          ...new Set(
            entries.map((entry) => folderOf(entry.path)).filter(Boolean),
          ),
        ].sort(comparePaths)
      : q || options.format
        ? []
        : [
            ...new Set(
              within
                .map((entry) => entry.path.slice(prefix.length))
                .filter((path) => path.includes("/"))
                .map((path) => prefix + path.split("/")[0] + "/"),
            ),
          ].sort(comparePaths);
    return {
      run,
      files,
      q,
      content,
      sort: options.sort,
      folders,
      corpusTotal: entries.length,
      formats: [
        ...new Set(
          (documentMode ? entries : within).map(({ path }) => fileFormat(path)),
        ),
      ].sort(),
      ...(matches
        ? {
            index: await indexStatus(run?.id),
            capped: matches.length > searchHitLimit,
          }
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
      title: titleOf(filename),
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
    const { run, files, q, content, sort, ...metadata } =
      await matchingFiles(query);
    files.sort(
      (a, b) =>
        (sort === "size"
          ? b.bytes - a.bytes
          : sort === "recent"
            ? (Date.parse(b.modifiedAt || "") || 0) -
              (Date.parse(a.modifiedAt || "") || 0)
            : 0) || comparePaths(a.path, b.path),
    );
    const page = files.slice(offset, offset + limit);
    const snippets = await pageSnippets(
      run,
      q,
      content,
      page.map(({ path }) => path),
    );
    return {
      ...metadata,
      total: files.length,
      snapshot: run?.id || null,
      files: page.map((file) => ({
        ...file,
        ...(snippets.has(file.path)
          ? { snippet: snippets.get(file.path) }
          : {}),
      })),
    };
  }
  async function documentCatalog(
    query: URLSearchParams,
    notes: CatalogDocument[],
  ) {
    const offset = integer(query, "offset", 0, 20000);
    const limit = integer(query, "limit", 24, 100) || 24;
    const { run, files, q, content, sort, ...metadata } = await matchingFiles(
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
    const page = entries.slice(offset, offset + limit);
    const snippets = await pageSnippets(
      run,
      q,
      content,
      page.flatMap((entry) => ("file" in entry ? [entry.path] : [])),
    );
    return {
      ...metadata,
      total: entries.length,
      corpus: Boolean(run),
      documents: page.map((entry) =>
        "file" in entry
          ? card(entry.file, entry.run, snippets.get(entry.path))
          : entry,
      ),
    };
  }
  function snapshotBlobs(entries: PortableEntry[]): CorpusBlobs {
    const copies = new Map<string, { key: string; size: number }[]>();
    for (const entry of entries) {
      if (!entry.content_hash || !entry.storage_key) continue;
      const key = blobKey(entry.content_hash);
      const original = {
        key: entry.storage_key,
        size: Number(entry.byte_count),
      };
      const alternatives = copies.get(key);
      if (alternatives) alternatives.push(original);
      else copies.set(key, [original]);
    }
    return {
      async get(key, range) {
        const alternatives = copies.get(key) || [];
        for (let index = alternatives.length - 1; index >= 0; index--) {
          const original = alternatives[index];
          const body = await corpus.storage.open(original.key, range);
          if (body) return { body, size: range?.length ?? original.size };
        }
        return null;
      },
    };
  }
  async function withArchive<T>(
    row: PortableEntry,
    use: (
      access: { blobs: ReturnType<typeof snapshotBlobs> },
      source: { bytes: number; sha256: string },
    ) => Promise<T>,
  ) {
    const release = await corpus.storage.pin(row.storage_key!);
    requireCorpus(release, "ARCHIVE_UNAVAILABLE");
    try {
      return await use(
        { blobs: snapshotBlobs([row]) },
        { bytes: Number(row.byte_count), sha256: row.content_hash! },
      );
    } finally {
      await release();
    }
  }
  const inspectArchive = (
    row: PortableEntry,
    member?: string,
    limit?: number,
  ) =>
    withArchive(row, (access, source) =>
      inspectCorpusZip(access, source, member, limit),
    );
  async function fileContext(query: URLSearchParams) {
    const run = await publishedRun(query.get("snapshot"));
    requireCorpus(run, "CORPUS_FILE_NOT_FOUND");
    const row = await corpus.find(run.id, query.get("path") || "");
    requireCorpus(row, "CORPUS_FILE_NOT_FOUND");
    return {
      path: row.path,
      row,
      file: portableFile(row),
      run,
      member: query.get("member"),
    };
  }
  async function info(context: Awaited<ReturnType<typeof fileContext>>) {
    const { file, path, run, row } = context;
    const members = context.member
      ? (await inspectArchive(row)).members
      : undefined;
    const item = members && archiveMember(members, context.member!);
    if (members) requireCorpus(item, "ARCHIVE_MEMBER_NOT_FOUND");
    const member = item?.path;
    const folder = folderOf(composed(member || path));
    const siblings = (members || (await corpus.rows(run.id)))
      .filter((entry) => folderOf(composed(entry.path)) === folder)
      .sort((a, b) => comparePaths(a.path, b.path));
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
      ...(linkRoots.length ? { linkRoots } : {}),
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
  async function file(
    request: Request,
    query: URLSearchParams,
    original: (
      open: () => Promise<ReadableStream<Uint8Array> | null>,
    ) => Promise<ReadableStream<Uint8Array> | null> = (open) => open(),
  ) {
    const context = await fileContext(query);
    const { path, file, member, run, row } = context;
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
    const opened = member
      ? await inspectArchive(row, member, limit)
      : undefined;
    const content = opened?.content;
    const stored = opened
      ? archiveMember(opened.members, member!)?.path || target
      : target;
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
      if (mode === "text") return { body: decodeText(data).text };
      const entries = member ? [] : await corpus.rows(run.id);
      const files = new Map(entries.map((entry) => [entry.path, entry]));
      const body = decodeText(data).text;
      const render = (resource?: Parameters<typeof renderCorpusHtml>[4]) =>
        renderCorpusHtml(
          body,
          stored,
          run.id,
          {
            blobs: snapshotBlobs(entries),
            corpus: {
              linkRoots: () => linkRoots,
              find(path: string) {
                const entry = files.get(composed(path));
                return entry ? portableFile(entry) : null;
              },
            },
          },
          resource,
        );
      // Index the archive once for every resource of the page.
      const html = member
        ? await withArchive(row, async (access, source) => {
            const archive = await openCorpusZip(access, source);
            try {
              return await render(async (resource, remainingBytes) => {
                const bytes = await archive.read(
                  resource,
                  Math.min(remainingBytes, ARCHIVE_RESOURCE_BYTES),
                );
                return bytes ? { bytes, mime: corpusMime(resource) } : null;
              });
            } finally {
              archive.close();
            }
          })
        : await render();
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
      : await original(() =>
          corpus.storage.open(row.storage_key!, range || undefined),
        );
    requireCorpus(payload, "ORIGINAL_UNAVAILABLE");
    const inline =
      mode === "view" &&
      /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(mime);
    return new Response(payload, {
      status: range ? 206 : 200,
      headers: {
        "Content-Type": mime,
        "Content-Disposition": withAttachment(
          stored.split("/").at(-1)!,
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
    const folder = composed(folderOf(path));
    const offset = integer(query, "offset", 0, 20000);
    const archives = entries.filter(
      (entry) =>
        folderOf(entry.path) === folder && fileFormat(entry.path) === "zip",
    );
    const name = path.slice(folderOf(path).length);
    const matches = [];
    let unreadable = 0;
    for (const archive of archives.slice(offset, offset + 5)) {
      try {
        const { members } = await inspectArchive(archive);
        const member = archiveMember(members, name);
        if (member)
          matches.push({ archivePath: archive.path, member: member.path });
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
    const { run, path, file } = await fileContext(query);
    const pathHash = sha(path);
    const kind = portableIndexKind(path);
    const [indexed, damage, references, backlinks, partialSources, index] =
      await Promise.all([
        db.query(
          `SELECT 1 FROM cahier_search_bodies WHERE content_hash=? AND kind=?
           UNION ALL SELECT 1 FROM cahier_search WHERE content_hash=? LIMIT 1`,
          [file.sha256, kind, file.sha256],
        ),
        db.query(
          "SELECT 1 FROM cahier_search_partial WHERE content_hash=? AND kind=?",
          [file.sha256, kind],
        ),
        db.query<{ href: string }>(
          "SELECT href FROM cahier_links WHERE content_hash=? AND kind=? ORDER BY link_hash",
          [file.sha256, kind],
        ),
        db.query<{ path: string; href: string }>(
          `SELECT e.path,l.href FROM cahier_entries e JOIN cahier_links l ON l.content_hash=e.content_hash
        AND l.kind=${indexKind}
        WHERE e.run_id=? AND e.path_hash<>? ORDER BY e.path_hash,l.link_hash LIMIT 5001`,
          [run.id, pathHash],
        ),
        db.query(
          `SELECT 1 FROM cahier_entries e ${searchBodies}
         WHERE e.run_id=? AND e.path_hash<>? AND (${indexableFilter}) AND (
           (e.byte_count>? AND COALESCE(s.content_hash,legacy.content_hash) IS NOT NULL) OR ${damaged} OR EXISTS (
             SELECT 1 FROM cahier_links l WHERE l.content_hash=e.content_hash AND l.kind=${indexKind}
             LIMIT 1 OFFSET ?
           )
         ) LIMIT 1`,
          [run.id, pathHash, PORTABLE_INDEX_LIMIT, DOCUMENT_LINK_LIMIT - 1],
        ),
        indexStatus(run.id),
      ]);
    const files = new Map<string, [string, string]>();
    const folders = new Map<string, [string, string, string | null]>();
    const resolved = references.flatMap(({ href }) => {
      const ref = resolveDocumentLink(path, href, linkRoots);
      if (!ref) return [];
      const snapshot = ref.snapshot || run.id;
      const target = composed(ref.path);
      const targetHash = sha(target);
      const key = JSON.stringify([snapshot, targetHash]);
      if (!target || target.endsWith("/")) {
        // A trailing slash and the next ASCII character delimit the prefix.
        const upper = target ? target.slice(0, -1) + "0" : null;
        folders.set(key, [snapshot, target, upper]);
      } else files.set(key, [snapshot, targetHash]);
      return [{ ref, snapshot, key }];
    });
    const targetPairs = [...files.values()];
    const targetStates = new Map<
      string,
      Relations["outgoing"][number]["state"]
    >();
    // Two bindings per reference. Stay under the Worker SQLite limit.
    for (let offset = 0; offset < targetPairs.length; offset += 40) {
      const batch = targetPairs.slice(offset, offset + 40);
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
        targetStates.set(
          JSON.stringify([run_id, path_hash]),
          object_state === "ready"
            ? "available"
            : storage_key && !object_state
              ? "pruned"
              : "unavailable",
        );
    }
    const folderRanges = [...folders.values()];
    const entryPath =
      db.dialect === "mariadb"
        ? "BINARY e.path"
        : db.dialect === "postgres"
          ? 'e.path COLLATE "C"'
          : "e.path";
    // Durable SQLite accepts five terms in a compound SELECT, but any number of
    // rows in VALUES. MariaDB finds nothing with prepared values in VALUES.
    const folderRows = (count: number) =>
      db.dialect === "sqlite"
        ? `VALUES ${Array(count).fill("(?,?,?)").join(",")}`
        : Array(count).fill("SELECT ?,?,?").join(" UNION ALL ");
    for (let offset = 0; offset < folderRanges.length; offset += 30) {
      const batch = folderRanges.slice(offset, offset + 30);
      const found = await db.query<{ run_id: string; prefix: string }>(
        `WITH folders(run_id,prefix,upper_bound) AS (
           ${folderRows(batch.length)}
         )
         SELECT f.run_id,f.prefix FROM folders f JOIN cahier_runs r ON r.id=f.run_id
         WHERE r.stage='published' AND EXISTS (
           SELECT 1 FROM cahier_entries e WHERE e.run_id=f.run_id
             AND (f.upper_bound IS NULL OR (${entryPath}>=f.prefix AND ${entryPath}<f.upper_bound))
         )`,
        batch.flat(),
      );
      for (const { run_id, prefix } of found)
        targetStates.set(JSON.stringify([run_id, sha(prefix)]), "available");
    }
    const outgoing: Relations["outgoing"] = resolved.map(
      ({ ref, snapshot, key }) => ({
        ...ref,
        href:
          corpusUrl(ref.path, snapshot) +
          (ref.member ? `&member=${encodeURIComponent(ref.member)}` : "") +
          (ref.fragment ? `&fragment=${encodeURIComponent(ref.fragment)}` : ""),
        state: targetStates.get(key) ?? "missing",
      }),
    );
    const incoming = [
      ...new Set(
        backlinks
          .filter((entry) => {
            const ref = resolveDocumentLink(entry.path, entry.href, linkRoots);
            return (
              ref &&
              composed(ref.path) === path &&
              (!ref.snapshot || ref.snapshot === run.id)
            );
          })
          .map(({ path }) => path),
      ),
    ];
    const analyzed = indexed.length > 0 && indexablePath(path);
    const textLimited = analyzed && file.bytes > PORTABLE_INDEX_LIMIT;
    const linkLimited = analyzed && references.length >= DOCUMENT_LINK_LIMIT;
    const misread = analyzed && damage.length > 0;
    const coverage: NonNullable<Relations["coverage"]> = {
      outgoing: [],
      incoming: [],
      index,
    };
    if (!analyzed)
      coverage.outgoing.push(
        indexablePath(path) ? "not-analyzed" : "unsupported-format",
      );
    if (textLimited) coverage.outgoing.push("text-limit");
    if (linkLimited) coverage.outgoing.push("link-limit");
    if (misread) coverage.outgoing.push("text-encoding");
    if (partialSources.length) coverage.incoming.push("corpus-partial");
    if (incoming.length > 100) coverage.incoming.push("mentions-limit");
    if (backlinks.length > 5000) coverage.incoming.push("scan-limit");
    return {
      snapshot: run.id,
      outgoing,
      incoming: incoming
        .slice(0, 100)
        .map((path) => ({ path, href: corpusUrl(path, run.id) })),
      analyzed,
      partial: textLimited || linkLimited || misread,
      incomingPartial: coverage.incoming.length > 0,
      index: coverage.index,
      coverage,
    };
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
    publications: corpus.publications.list,
    publicationDetails: corpus.publications.details,
    home,
  };
}
