import { comparePaths } from "../shared/collation.ts";
import type { Store } from "./archive.ts";
import type { PublicationItem, PublicationSummary } from "../shared/types.ts";
import { corpusUrl, isRootArchive } from "../shared/corpus.ts";
import { localDate } from "./schedule.ts";

type Entry = {
  library_id: string;
  path: string;
  version: number;
  sha256: string;
};
type Event = {
  id: string;
  previous_id: string | null;
  published_at: string;
  files: number;
  added: number;
  updated: number;
  removed: number;
  preview: string;
};
type Change = PublicationItem & { hash: string };

// Summaries are durable: opening the journal must not rescan every past snapshot.
// Details keep one bounded metadata-only diff in memory; originals are never read.
export function publicationCatalog(
  store: Store,
  hasCorpus = false,
  visible = (path: string) => !isRootArchive(path),
) {
  const db = store.db;
  if (hasCorpus)
    db.exec(`CREATE TABLE IF NOT EXISTS corpus_publication_events (
    id TEXT PRIMARY KEY, previous_id TEXT, published_at TEXT NOT NULL,
    files INTEGER NOT NULL, added INTEGER NOT NULL, updated INTEGER NOT NULL, removed INTEGER NOT NULL, preview TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS corpus_publication_dates ON corpus_publication_events(published_at);`);
  let cached: {
    id: string;
    previous: string | null;
    files: number;
    changes: Change[];
  } | null = null;
  function diff(id: string, previous: string | null) {
    if (cached?.id === id && cached.previous === previous) return cached;
    const entries = (run: string | null) =>
      run
        ? db
            .prepare<Entry>(
              "SELECT library_id,path,version,sha256 FROM corpus_entries WHERE run_id=? ORDER BY path",
            )
            .all(run)
            .filter((e) => visible(e.path))
        : [];
    const current = entries(id),
      old = new Map(entries(previous).map((e) => [e.library_id, e]));
    const changes: Change[] = [];
    const add = (
      e: Entry,
      kind: Change["kind"],
      prior: Entry | undefined,
      snapshot: string,
    ) =>
      changes.push({
        id: e.library_id,
        title: e.path.split("/").at(-1)!,
        path: e.path,
        kind,
        version: e.version,
        previousVersion: prior?.version ?? null,
        href: corpusUrl(e.path, snapshot),
        hash: e.sha256,
      });
    for (const e of current) {
      const prior = old.get(e.library_id);
      if (!prior) add(e, "added", undefined, id);
      else if (e.path !== prior.path || e.sha256 !== prior.sha256)
        add(e, "updated", prior, id);
      old.delete(e.library_id);
    }
    for (const e of old.values()) add(e, "removed", e, previous!);
    changes.sort(
      (a, b) =>
        Number(a.path.includes("/")) - Number(b.path.includes("/")) ||
        comparePaths(a.path, b.path),
    );
    return (cached = { id, previous, files: current.length, changes });
  }
  function synchronize() {
    if (!hasCorpus) return;
    const head = store.getSetting("corpusPublished");
    if (!head || store.getSetting("corpusPublicationsHead") === head) return;
    // Several ready transfers released together are one actual publication.
    // Use the final snapshot of that release, not intermediate validation receipts.
    const releases = new Map<string, string>();
    for (const r of db
      .prepare<{ id: string; published_at: string }>(
        "SELECT id,published_at FROM corpus_runs WHERE state='published' ORDER BY published_at,created_at,rowid",
      )
      .all())
      releases.set(r.published_at, r.id);
    const known = new Set(
      db
        .prepare<{ id: string }>("SELECT id FROM corpus_publication_events")
        .all()
        .map((e) => e.id),
    );
    db.transaction(() => {
      let previous: string | null = null;
      for (const [at, id] of releases) {
        if (!known.has(id)) {
          const d = diff(id, previous);
          const count = (kind: Change["kind"]) =>
            d.changes.filter((c) => c.kind === kind).length;
          db.prepare(
            "INSERT INTO corpus_publication_events VALUES (?,?,?,?,?,?,?,?)",
          ).run(
            id,
            previous,
            at,
            d.files,
            count("added"),
            count("updated"),
            count("removed"),
            JSON.stringify(d.changes.slice(0, 5).map((c) => c.path)),
          );
        }
        previous = id;
      }
      store.setSetting("corpusPublicationsHead", head);
    });
  }
  function all(): PublicationSummary[] {
    synchronize();
    const legacy: PublicationSummary[] = store.publications().map((p) => ({
      id: p.id,
      // The stored day belongs to the scheduler; a catch-up can release later.
      date: localDate(new Date(p.created_at)),
      created_at: p.created_at,
      source: "carnet",
      mode: p.mode,
      files: p.changes.length,
      added: p.changes.filter((c) => c.from_version === 1).length,
      updated: p.changes.filter((c) => c.from_version !== 1).length,
      removed: 0,
      preview: p.changes.slice(0, 5).map((c) => c.title),
      href: null,
    }));
    const corpus: PublicationSummary[] = hasCorpus
      ? db
          .prepare<Event>(
            "SELECT * FROM corpus_publication_events WHERE added+updated+removed>0 ORDER BY published_at DESC,rowid DESC",
          )
          .all()
          .map((e) => ({
            id: e.id,
            date: localDate(new Date(e.published_at)),
            created_at: e.published_at,
            source: "corpus",
            mode: "corpus",
            files: e.files,
            added: e.added,
            updated: e.updated,
            removed: e.removed,
            preview: JSON.parse(e.preview) as string[],
            href: corpusUrl("", e.id),
          }))
      : [];
    return [...corpus, ...legacy].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );
  }
  function list(offset = 0, limit = 20, id = "") {
    const items = all().filter((p) => !id || p.id === id);
    return { items: items.slice(offset, offset + limit), total: items.length };
  }
  function details(id: string, offset = 0, limit = 50) {
    synchronize();
    const e = hasCorpus
      ? db
          .prepare<Event>("SELECT * FROM corpus_publication_events WHERE id=?")
          .get(id)
      : undefined;
    if (e) {
      const changes = diff(id, e.previous_id).changes;
      const page = changes.slice(offset, offset + limit);
      const pruned = new Set(
        page.length
          ? db
              .prepare<{ sha256: string }>(
                `SELECT sha256 FROM corpus_pruned_content WHERE sha256 IN (${page.map(() => "?").join(",")})`,
              )
              .all(...page.map((c) => c.hash))
              .map((p) => p.sha256)
          : [],
      );
      return {
        items: page.map(({ hash, ...c }) => ({
          ...c,
          href: pruned.has(hash) ? null : c.href,
        })),
        total: changes.length,
      };
    }
    const legacy = store.publications().find((p) => p.id === id);
    if (!legacy) return null;
    return {
      items: legacy.changes.slice(offset, offset + limit).map((c) => ({
        id: c.id,
        title: c.title,
        path: "",
        kind: c.from_version === 1 ? ("added" as const) : ("updated" as const),
        version: c.to_version,
        previousVersion: c.from_version === 1 ? null : c.from_version - 1,
        href: `/documents/${c.id}?version=${c.to_version}`,
      })),
      total: legacy.changes.length,
    };
  }
  return { all, list, details };
}
