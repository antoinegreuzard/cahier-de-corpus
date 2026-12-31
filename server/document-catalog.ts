import { comparePaths } from "../shared/collation.ts";
import type { Store } from "./archive.ts";
import type { Corpus } from "./corpus.ts";
import { sha } from "./corpus.ts";
import type { CatalogDocument, Category } from "../shared/types.ts";
import { composed, corpusUrl, isRootArchive } from "../shared/corpus.ts";
import {
  fold,
  fileFormat,
  folderOf,
  type SearchOptions,
} from "../shared/search.ts";
import type { ContentIndex } from "./content-index.ts";
export function documentCategory(path: string): Category {
  const name = fold(path);
  return /veille/.test(name)
    ? "veille"
    : /plan/.test(name)
      ? "plan"
      : /contact|correspondance/.test(name)
        ? "correspondance"
        : /hypothese/.test(name)
          ? "hypotheses"
          : /rapport|resultat/.test(name)
            ? "resultats"
            : /suivi|atlas|releve|audit/.test(name)
              ? "travaux"
              : "sources";
}

type CatalogOrder = Pick<
  CatalogDocument,
  "path" | "bytes" | "imported_at" | "modifiedAt"
>;

export function compareCatalogDocuments(
  a: CatalogOrder,
  b: CatalogOrder,
  sort = "name",
) {
  const primary =
    sort === "recent"
      ? Date.parse(b.modifiedAt || b.imported_at) -
        Date.parse(a.modifiedAt || a.imported_at)
      : sort === "size"
        ? b.bytes - a.bytes
        : Number(a.path.includes("/")) - Number(b.path.includes("/"));
  return primary || comparePaths(a.path, b.path);
}

// Build cards from indexed metadata, never by loading thousands of originals.
export function documentCatalog(store: Store, corpus?: Corpus) {
  let cached:
    | {
        key: string;
        value: {
          documents: CatalogDocument[];
          remaining: ReturnType<Store["list"]>;
          corpus: boolean;
          corpusFiles: number;
          revisions: number;
        };
      }
    | undefined;
  function all() {
    const legacy = store.list();
    const bySource = new Map(legacy.map((d) => [d.source_key, d]));
    const includedLegacy = new Set<string>();
    const index = corpus?.index();
    const cacheKey =
      (index?.snapshot || "") +
      (store.getSetting("corpusLastPrune") || "") +
      JSON.stringify(legacy);
    if (cached?.key === cacheKey) return cached.value;
    const documents: CatalogDocument[] = (index?.files || []).map((f) => {
      const related = [
        bySource.get(`library/${f.libraryId}`),
        bySource.get(f.path),
      ].filter((d) => !!d);
      for (const d of related) includedLegacy.add(d.id);
      const original = related[0];
      const filename = f.path.split("/").at(-1)!;
      return {
        id: sha(`library/${f.libraryId}`).slice(0, 24),
        href: corpusUrl(f.path, index!.snapshot!),
        path: f.path,
        title:
          original?.title ||
          filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
        category: original?.category || documentCategory(filename),
        excerpt: f.path,
        filename,
        version: f.version,
        bytes: f.bytes,
        source_date: null,
        imported_at: index!.importedAt,
        modifiedAt: f.modifiedAt,
      };
    });
    const remaining = legacy.filter(
      (d) => !includedLegacy.has(d.id) && !isRootArchive(d.source_key),
    );
    documents.push(
      ...remaining.map((d) => ({
        ...d,
        href: `/documents/${d.id}`,
        path: d.source_key,
      })),
    );
    documents.sort(compareCatalogDocuments);
    const value = {
      documents,
      remaining,
      corpus: !!index?.snapshot,
      corpusFiles: index?.files.length || 0,
      revisions:
        (index?.revisions || 0) +
        remaining.reduce(
          (n, d) => n + store.document(d.id)!.versions.length,
          0,
        ),
    };
    cached = { key: cacheKey, value };
    return value;
  }
  function list(
    q = "",
    selectedCategory = "",
    offset = 0,
    limit = 24,
    options?: SearchOptions,
    reading?: ContentIndex,
  ) {
    const data = all();
    const search = fold(q);
    const folder = composed(options?.folder || "");
    const content =
      options?.scope === "content" ? reading?.search(q) : undefined;
    const hits = new Map(content?.hits.map((h) => [h.path, h]));
    // Legacy notes retain their text search; corpus originals use title/path.
    const legacyIds = new Set(data.remaining.map((d) => d.id));
    const textMatches = q
      ? new Set(
          store
            .list({ q })
            .filter((d) => legacyIds.has(d.id))
            .map((d) => d.id),
        )
      : null;
    const documents = data.documents.filter(
      (d) =>
        (!selectedCategory || d.category === selectedCategory) &&
        (!folder || composed(d.path).startsWith(folder)) &&
        (!options?.format || fileFormat(d.path) === options.format) &&
        (!search ||
          (options?.scope === "content"
            ? hits.has(d.path)
            : fold(d.title + " " + d.path).includes(search)) ||
          textMatches?.has(d.id)),
    );
    const sort = options?.sort;
    if (sort === "recent" || sort === "size")
      documents.sort((a, b) => compareCatalogDocuments(a, b, sort));
    return {
      documents: documents.slice(offset, offset + limit).map((d) => ({
        ...d,
        ...(hits.has(d.path)
          ? {
              excerpt: hits.get(d.path)!.snippet,
              href: d.href + `&highlight=${encodeURIComponent(q)}`,
            }
          : {}),
      })),
      total: documents.length,
      corpus: data.corpus,
      folders: [
        ...new Set(
          data.documents.map((d) => folderOf(composed(d.path))).filter(Boolean),
        ),
      ].sort(),
      formats: [
        ...new Set(data.documents.map((d) => fileFormat(d.path))),
      ].sort(),
      ...(content ? { index: content.status, capped: content.capped } : {}),
    };
  }
  return { all, list };
}
