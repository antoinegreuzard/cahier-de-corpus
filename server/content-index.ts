import type { Store } from "./archive.ts";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { blobKey } from "./corpus-blobs.ts";
import { boundedBody } from "./corpus-reader.ts";
import { corpusUrl, resolveCorpusLink } from "../shared/corpus.ts";
import { applicationHref } from "../shared/navigation.ts";
import {
  type ContentResults,
  type IndexStatus,
  type Relations,
} from "../shared/search.ts";
import { CORPUS_DATABASE_BUDGET } from "./corpus-retention.ts";

export const INDEX_LIMITS = {
  fileBytes: 256 * 1024,
  textBytes: 384 * 1024 * 1024,
  dailyReads: 100000,
  dailyWrites: 20000,
};
const eligible = (path: string) =>
  /\.(md|markdown|txt|csv|json|jsonl|html|htm)$/i.test(path);
const html = (path: string) => /\.html?$/i.test(path);
type Saved = Omit<
  IndexStatus,
  "limits" | "complete" | "snapshotCurrent" | "cleanupPending"
> & {
  generation: number;
  obsolete: number[];
  // Older checkpoints used offsets into a full manifest. IDs let a cold
  // alarm load only its next eight entries, without scanning publication history.
  todo: (string | number)[];
};
type Indexed = {
  id: number;
  sha: string;
  kind: number;
  bytes: number;
  partial: number;
  links: string;
};
export { extractLinks } from "./document-links.ts";
import { extractLinks } from "./document-links.ts";
export function contentIndex(
  store: Store,
  access: CorpusAccess,
  databaseBytes = () => 0,
) {
  const db = store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS reading_content (id INTEGER PRIMARY KEY, sha TEXT NOT NULL, kind INTEGER NOT NULL, bytes INTEGER NOT NULL, partial INTEGER NOT NULL, links TEXT NOT NULL, UNIQUE(sha,kind));
    CREATE VIRTUAL TABLE IF NOT EXISTS reading_fts USING fts5(body, tokenize='unicode61 remove_diacritics 2');`);
  const fresh = (): Saved => ({
    enabled: false,
    snapshot: null,
    cursor: 0,
    total: 0,
    indexed: 0,
    partial: 0,
    bytes: 0,
    paused: "",
    day: "",
    reads: 0,
    writes: 0,
    generation: 0,
    obsolete: [],
    todo: [],
  });
  const state: Saved =
    JSON.parse(store.getSetting("readingIndex") || "null") || fresh();
  let busy = false;
  const save = () => store.setSetting("readingIndex", JSON.stringify(state));
  const metrics = () =>
    db.metrics?.() || {
      reads: 0,
      writes: Number(
        db.prepare<{ n: number }>("SELECT total_changes() n").get()!.n,
      ),
    };
  const status = (): IndexStatus => ({
    enabled: state.enabled,
    snapshot: state.snapshot,
    cursor: state.cursor,
    total: state.total,
    indexed: state.indexed,
    partial: state.partial,
    bytes: state.bytes,
    paused: state.paused,
    day: state.day,
    reads: state.reads,
    writes: state.writes,
    limits: INDEX_LIMITS,
    snapshotCurrent:
      !!state.snapshot &&
      state.snapshot === store.getSetting("corpusPublished"),
    cleanupPending: state.obsolete.length > 0,
    complete:
      !!state.snapshot &&
      state.snapshot === store.getSetting("corpusPublished") &&
      state.cursor >= state.total &&
      !state.obsolete.length,
  });
  function configure(enabled: boolean) {
    state.enabled = enabled;
    state.paused = "";
    save();
    return status();
  }
  function next() {
    if (!state.enabled) return null;
    if (state.paused === "daily-budget")
      return Date.parse(state.day + "T00:00:00Z") + 86400000 + 60000;
    if (state.paused) return null;
    return !status().complete ? Date.now() + 60000 : null;
  }
  async function step(now = new Date()) {
    if (busy || !state.enabled) return status();
    busy = true;
    const before = metrics();
    try {
      const day = now.toISOString().slice(0, 10);
      if (state.day !== day) {
        state.day = day;
        state.reads = 0;
        state.writes = 0;
        if (state.paused === "daily-budget") state.paused = "";
      }
      if (
        state.reads >= INDEX_LIMITS.dailyReads - 15000 ||
        state.writes >= INDEX_LIMITS.dailyWrites - 1500
      ) {
        state.paused = "daily-budget";
        return status();
      }
      const snapshot = access.corpus.snapshot();
      if (!snapshot) return status();
      const prepare =
        state.snapshot !== snapshot ||
        state.todo.some((entry) => typeof entry === "number");
      const files = (
        prepare
          ? db
              .prepare<{ path: string; sha256: string; library_id: string }>(
                "SELECT library_id,path,sha256 FROM corpus_entries WHERE run_id=? ORDER BY path",
              )
              .all(snapshot)
          : []
      )
        .filter((f) => eligible(f.path))
        .sort(
          (a, b) =>
            Number(a.path.startsWith("Archives/")) -
              Number(b.path.startsWith("Archives/")) ||
            a.path.split("/").length - b.path.split("/").length ||
            a.path.localeCompare(b.path, "fr", { numeric: true }),
        );
      if (state.snapshot !== snapshot) {
        state.snapshot = snapshot;
        const known = db
          .prepare<Indexed>("SELECT id,sha,kind FROM reading_content")
          .all();
        const current = new Set(
          files.map((f) => f.sha256 + ":" + Number(html(f.path))),
        );
        const existing = new Set(known.map((r) => r.sha + ":" + r.kind));
        state.obsolete = known
          .filter((r) => !current.has(r.sha + ":" + r.kind))
          .map((r) => r.id);
        state.todo = files.flatMap((f) =>
          existing.has(f.sha256 + ":" + Number(html(f.path)))
            ? []
            : [f.library_id],
        );
        state.cursor = files.length - state.todo.length;
        state.total = files.length;
        state.paused = "";
        save();
      } else if (prepare) {
        state.todo = state.todo.map((entry) =>
          typeof entry === "number" ? files[entry].library_id : entry,
        );
        save();
      }
      if (state.paused) return status();
      // Delete obsolete index entries in bounded batches. Originals and publication history are untouched.
      if (state.obsolete.length) {
        db.transaction(() => {
          for (const id of state.obsolete.splice(0, 8)) {
            const row = db
              .prepare<Indexed>(
                "SELECT bytes,partial FROM reading_content WHERE id=?",
              )
              .get(id)!;
            db.prepare("DELETE FROM reading_fts WHERE rowid=?").run(id);
            db.prepare("DELETE FROM reading_content WHERE id=?").run(id);
            state.bytes -= row.bytes;
            state.indexed--;
            state.partial -= row.partial;
          }
          state.generation++;
          save();
        });
        return status();
      }
      for (
        let processed = 0;
        processed < 8 && state.todo.length && state.enabled;
        processed++
      ) {
        const measured = metrics();
        if (
          state.reads + measured.reads - before.reads >=
            INDEX_LIMITS.dailyReads - 1000 ||
          state.writes + measured.writes - before.writes >=
            INDEX_LIMITS.dailyWrites - 1000
        ) {
          state.paused = "daily-budget";
          break;
        }
        const entry = db
          .prepare<{ metadata: string; sha256: string }>(
            "SELECT metadata,sha256 FROM corpus_entries WHERE run_id=? AND library_id=?",
          )
          .get(snapshot, state.todo[0]);
        if (!entry) {
          state.paused = "original-unavailable";
          break;
        }
        const file = {
          ...JSON.parse(entry.metadata),
          sha256: entry.sha256,
        } as { path: string; bytes: number; sha256: string };
        if (
          db
            .prepare("SELECT 1 FROM reading_content WHERE sha=? AND kind=?")
            .get(file.sha256, Number(html(file.path)))
        ) {
          state.todo.shift();
          state.cursor++;
          continue;
        }
        const length = Math.min(file.bytes, INDEX_LIMITS.fileBytes);
        if (
          state.bytes + length > INDEX_LIMITS.textBytes ||
          databaseBytes() + length * 5 + 8 * 1024 * 1024 >=
            CORPUS_DATABASE_BUDGET
        ) {
          state.paused = "storage-budget";
          break;
        }
        const object = await access.blobs.get(
          blobKey(file.sha256),
          { offset: 0, length },
          snapshot,
        );
        if (!object) {
          state.paused = "original-unavailable";
          break;
        }
        const body = (await boundedBody(object.body, length)).toString("utf8");
        // A concurrent publication cannot expose new content through an older snapshot.
        const links = extractLinks(body, html(file.path));
        const partial = Number(length < file.bytes || links.length >= 256);
        db.transaction(() => {
          db.prepare(
            "INSERT INTO reading_content(sha,kind,bytes,partial,links) VALUES(?,?,?,?,?)",
          ).run(
            file.sha256,
            Number(html(file.path)),
            length,
            partial,
            JSON.stringify(links),
          );
          const row = db
            .prepare<{ id: number }>(
              "SELECT id FROM reading_content WHERE sha=? AND kind=?",
            )
            .get(file.sha256, Number(html(file.path)))!;
          if (!html(file.path))
            db.prepare("INSERT INTO reading_fts(rowid,body) VALUES(?,?)").run(
              row.id,
              body,
            );
          state.bytes += length;
          state.indexed++;
          state.partial += partial;
          state.todo.shift();
          state.cursor++;
          state.generation++;
          save();
        });
      }
    } catch {
      Object.assign(
        state,
        JSON.parse(store.getSetting("readingIndex") || "null") || fresh(),
      );
      state.paused = "index-error";
    } finally {
      const after = metrics();
      state.reads += after.reads - before.reads;
      state.writes += after.writes - before.writes + 2;
      try {
        save();
      } finally {
        busy = false;
      }
    }
    return status();
  }
  function search(q: string, snapshot?: string): ContentResults {
    const selected = access.corpus.index(snapshot),
      key = selected.snapshot;
    const terms = q.normalize("NFC").match(/[\p{L}\p{N}]+/gu) || [];
    if (!key || !terms.length)
      return { hits: [], capped: false, status: status() };
    // Quote tokens instead of accepting FTS operators or SQL from the URL.
    const expression = terms.map((t) => `"${t}"`).join(" AND ");
    const rows = db
      .prepare<{ sha: string; snippet: string; bytes: number }>(
        `SELECT c.sha, snippet(reading_fts,0,'','',' … ',32) snippet,c.bytes FROM reading_fts JOIN reading_content c ON c.id=reading_fts.rowid WHERE reading_fts MATCH ? AND c.kind=0 LIMIT 2001`,
      )
      .all(expression);
    // Use the already verified snapshot metadata. Joining by content hash in
    // corpus_entries would read every historical copy of an unchanged file.
    const paths = new Map<string, { path: string; bytes: number }[]>();
    for (const file of selected.files)
      if (eligible(file.path) && !html(file.path)) {
        const existing = paths.get(file.sha256) || [];
        existing.push({ path: file.path, bytes: file.bytes });
        paths.set(file.sha256, existing);
      }
    const hits: ContentResults["hits"] = [];
    for (const row of rows) {
      for (const file of paths.get(row.sha) || []) {
        hits.push({
          path: file.path,
          snippet: row.snippet,
          partial: file.bytes > row.bytes,
        });
        if (hits.length > 2000) break;
      }
      if (hits.length > 2000) break;
    }
    const coverage = status();
    if (coverage.snapshot !== key) {
      coverage.complete = false;
      coverage.snapshotCurrent = false;
    }
    return {
      hits: hits.slice(0, 2000),
      capped: rows.length > 2000 || hits.length > 2000,
      status: coverage,
    };
  }
  let relationCache: {
    key: string;
    rows: Map<string, { links: string[]; partial: boolean; bytes: number }>;
  } | null = null;
  function relations(path: string, snapshot?: string): Relations {
    const index = access.corpus.index(snapshot);
    const key = `${index.snapshot}:${state.generation}`;
    if (relationCache?.key !== key)
      relationCache = {
        key,
        rows: new Map(
          db
            .prepare<Indexed>(
              "SELECT sha,kind,links,partial,bytes FROM reading_content",
            )
            .all()
            .map((r) => [
              r.sha + ":" + r.kind,
              {
                links: JSON.parse(r.links),
                partial: !!r.partial,
                bytes: r.bytes,
              },
            ]),
        ),
      };
    const files = new Map(index.files.map((f) => [f.path, f]));
    const file = files.get(path),
      row =
        file &&
        relationCache.rows.get(file.sha256 + ":" + Number(html(file.path)));
    const resolve = (
      base: string,
      href: string,
    ): {
      path: string;
      fragment: string;
      snapshot?: string;
      member?: string;
    } | null => {
      const app = applicationHref(href);
      if (app) {
        const u = new URL(app, "https://local.invalid");
        return u.pathname === "/corpus" && u.searchParams.get("path")
          ? {
              path: u.searchParams.get("path")!,
              fragment: u.searchParams.get("fragment") || "",
              snapshot: u.searchParams.get("snapshot") || undefined,
              member: u.searchParams.get("member") || undefined,
            }
          : null;
      }
      return resolveCorpusLink(base, href);
    };
    const outgoing: Relations["outgoing"] = [];
    for (const href of row?.links || []) {
      const target = resolve(path, href);
      if (
        !target ||
        (target.path === path &&
          !target.member &&
          (!target.snapshot || target.snapshot === index.snapshot))
      )
        continue;
      let state: Relations["outgoing"][number]["state"] = "missing";
      const targetSnapshot = target.snapshot || index.snapshot!;
      let f =
        targetSnapshot === index.snapshot ? files.get(target.path) : undefined;
      if (targetSnapshot !== index.snapshot) {
        try {
          f = access.corpus.find(target.path, targetSnapshot) || undefined;
        } catch (error) {
          state =
            error instanceof Error && error.message === "CORPUS_VERSION_PRUNED"
              ? "pruned"
              : "unavailable";
        }
      }
      if (f) {
        const pruned = db
          .prepare("SELECT 1 FROM corpus_pruned_content WHERE sha256=?")
          .get(f.sha256);
        if (pruned) state = "pruned";
        else {
          const key = blobKey(f.sha256);
          const available =
            db.prepare("SELECT 1 FROM corpus_blobs WHERE key=?").get(key) ||
            access.hasOriginal?.(key);
          state = available ? "available" : "unavailable";
        }
      } else if (
        state === "missing" &&
        (!target.path || target.path.endsWith("/")) &&
        db
          .prepare(
            "SELECT 1 FROM corpus_entries WHERE run_id=? AND path>=? AND path<? LIMIT 1",
          )
          .get(targetSnapshot, target.path, target.path + "\uffff")
      )
        state = "available";
      else if (
        state === "missing" &&
        db
          .prepare(
            "SELECT 1 FROM corpus_runs r CROSS JOIN corpus_entries e ON e.run_id=r.id AND e.path=? WHERE r.state='published' AND (r.created_at,r.rowid)<(SELECT created_at,rowid FROM corpus_runs WHERE id=?) LIMIT 1",
          )
          .get(target.path, targetSnapshot)
      )
        state = "removed";
      outgoing.push({
        ...target,
        href:
          corpusUrl(target.path, targetSnapshot) +
          (target.member
            ? `&member=${encodeURIComponent(target.member)}`
            : "") +
          (target.fragment
            ? `&fragment=${encodeURIComponent(target.fragment)}`
            : ""),
        state,
      });
    }
    const incoming: Relations["incoming"] = [];
    for (const source of index.files) {
      if (
        source.path !== path &&
        relationCache.rows
          .get(source.sha256 + ":" + Number(html(source.path)))
          ?.links.some((h) => {
            const ref = resolve(source.path, h);
            return (
              ref?.path === path &&
              (!ref.snapshot || ref.snapshot === index.snapshot)
            );
          })
      )
        incoming.push({
          path: source.path,
          href: corpusUrl(source.path, index.snapshot!),
        });
      if (incoming.length >= 100) break;
    }
    const coverage: NonNullable<Relations["coverage"]> = {
      outgoing: [],
      incoming: [],
      index: status(),
    };
    if (!row)
      coverage.outgoing.push(
        eligible(path) ? "not-analyzed" : "unsupported-format",
      );
    else if (row.partial) {
      if (file && row.bytes < file.bytes) coverage.outgoing.push("text-limit");
      if (row.links.length >= 256) coverage.outgoing.push("link-limit");
      if (!coverage.outgoing.length) coverage.outgoing.push("legacy-partial");
    }
    if (state.snapshot !== index.snapshot)
      coverage.incoming.push("different-snapshot");
    if (!coverage.index.complete) coverage.incoming.push("processing");
    if (state.partial > 0) coverage.incoming.push("corpus-partial");
    if (incoming.length >= 100) coverage.incoming.push("mentions-limit");
    return {
      snapshot: index.snapshot || "",
      outgoing,
      incoming,
      analyzed: !!row,
      partial: !!row?.partial,
      incomingPartial: coverage.incoming.length > 0,
      coverage,
    };
  }
  return { status, configure, next, step, search, relations };
}
export type ContentIndex = ReturnType<typeof contentIndex>;
