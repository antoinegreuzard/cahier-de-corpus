import { comparePaths } from "../shared/collation.ts";
import type { Store } from "./archive.ts";
import type { CorpusAccess } from "./corpus-blobs.ts";
import { blobKey } from "./corpus-blobs.ts";
import { boundedBody } from "./corpus-reader.ts";
import { composed, corpusUrl } from "../shared/corpus.ts";
import {
  type ContentResults,
  type IndexStatus,
  type Relations,
} from "../shared/search.ts";
import { CORPUS_DATABASE_BUDGET, INDEX_LIMITS } from "./corpus-limits.ts";
import {
  DOCUMENT_LINK_LIMIT,
  extractLinks,
  resolveDocumentLink,
} from "./document-links.ts";
import { decodeText, isDamaged, type DecodedText } from "./text-encoding.ts";
import { isDailyCorpusQuota, transferFailure } from "./transfer-failure.ts";

export { INDEX_LIMITS };
// Entries written before this reading of the texts are checked once.
const TEXT_READING = "utf-16";
// Value of `partial` for a text that could not be read without loss.
const DAMAGED = 2;
const dailyThreshold = (limit: number, reserve: number) =>
  limit - Math.min(reserve, Math.floor(limit / 2));
const eligible = (path: string) =>
  /\.(md|markdown|txt|csv|json|jsonl|html|htm)$/i.test(path);
const html = (path: string) => /\.html?$/i.test(path);
type Saved = Omit<
  IndexStatus,
  "limits" | "complete" | "snapshotCurrent" | "cleanupPending"
> & {
  generation: number;
  reading?: typeof TEXT_READING;
  /** Progress of the check that replaces an earlier reading. */
  check?: {
    after: number;
    pass: number;
    until: number;
    /** Entries left by the previous pass, then by this one. */
    ids?: number[];
    skipped: number[];
  };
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
export function contentIndex(
  store: Store,
  access: CorpusAccess,
  databaseBytes = () => 0,
  { limits = INDEX_LIMITS, databaseLimit = CORPUS_DATABASE_BUDGET } = {},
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
    reading: TEXT_READING,
    obsolete: [],
    todo: [],
  });
  let saved = store.getSetting("readingIndex");
  const state: Saved = JSON.parse(saved || "null") || fresh();
  let busy = false;
  // Always the last statement of its transaction.
  const save = () => {
    const next = JSON.stringify(state);
    store.setSetting("readingIndex", next);
    saved = next;
  };
  const lastSaved = () => {
    try {
      return store.getSetting("readingIndex");
    } catch {
      // A spent quota can refuse this read too.
      return saved;
    }
  };
  const metrics = () =>
    db.metrics?.() || {
      reads: 0,
      writes: Number(
        db.prepare<{ n: number }>("SELECT total_changes() n").get()!.n,
      ),
    };
  const status = (): IndexStatus => ({
    enabled: state.enabled,
    mode: "background",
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
    limits,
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
    const soon = Date.now() + 60000;
    if (!state.paused && !status().complete) return soon;
    return state.reading === TEXT_READING
      ? null
      : Math.max(soon, state.check?.until || 0);
  }
  function remove(id: number) {
    const row = db
      .prepare<Indexed>("SELECT bytes,partial FROM reading_content WHERE id=?")
      .get(id)!;
    db.prepare("DELETE FROM reading_fts WHERE rowid=?").run(id);
    db.prepare("DELETE FROM reading_content WHERE id=?").run(id);
    state.bytes -= row.bytes;
    state.indexed--;
    state.partial -= Number(row.partial > 0);
  }
  // Links and coverage of a text, however its entry is written.
  function describe(
    decoded: DecodedText,
    { kind, truncated }: { kind: number; truncated: boolean },
  ) {
    let links: string[] = [];
    let partial = truncated;
    try {
      links = extractLinks(decoded.text, kind === 1);
    } catch {
      // Parser and traversal failures make only this document incomplete.
      console.error("READING_INDEX_LINK_EXTRACTION_FAILED");
      partial = true;
    }
    return {
      links: JSON.stringify(links),
      partial: isDamaged(decoded)
        ? DAMAGED
        : Number(partial || links.length >= DOCUMENT_LINK_LIMIT),
    };
  }
  // Earlier versions read every text as UTF-8. Once the rest is ready, read
  // again what they may have misread. An entry stays searchable until its
  // replacement is ready. One that cannot be read delays none of the others:
  // it is tried again, less and less often, then once a day.
  async function correct(snapshot: string, now: Date) {
    const check = structuredClone(
      state.check || { after: 0, pass: 0, until: 0, skipped: [] },
    );
    if (check.until > now.getTime()) return;
    const columns = `c.id,c.sha,c.kind,c.bytes,c.partial,
      instr(f.body,?)+instr(f.body,?) damaged
      FROM reading_content c LEFT JOIN reading_fts f ON f.rowid=c.id`;
    const ids = check.ids?.splice(0, 8);
    const rows = db
      .prepare<
        Omit<Indexed, "links"> & {
          damaged: number | null;
        }
      >(
        ids
          ? `SELECT ${columns} WHERE c.id IN (${ids.map(() => "?").join(",")})`
          : `SELECT ${columns} WHERE c.id>? ORDER BY c.id LIMIT 64`,
      )
      .all("\ufffd", "\0", ...(ids || [check.after]));
    const updates: {
      row: (typeof rows)[number];
      body?: string;
      links?: string;
      partial: number;
    }[] = [];
    let reads = 0;
    let finished = ids ? !check.ids?.length : rows.length < 64;
    for (const row of rows) {
      // The text of a page is not kept here, only its original tells.
      if (
        ids ||
        (row.partial !== DAMAGED && row.bytes && (row.kind || row.damaged))
      ) {
        if (reads++ === 8) {
          finished = false;
          break;
        }
        try {
          const object = await access.blobs.get(
            blobKey(row.sha),
            { offset: 0, length: row.bytes },
            snapshot,
          );
          if (!object) updates.push({ row, partial: DAMAGED });
          else {
            const truncated = row.partial > 0 && row.bytes >= limits.fileBytes;
            const decoded = decodeText(
              await boundedBody(object.body, row.bytes),
              row.bytes >= limits.fileBytes,
            );
            if (!row.kind || decoded.encoding !== "utf-8" || isDamaged(decoded))
              updates.push({
                row,
                body: decoded.text,
                ...describe(decoded, { kind: row.kind, truncated }),
              });
          }
        } catch {
          console.error("READING_INDEX_CHECK_FAILED");
          check.skipped.push(row.id);
          // Nothing yet says that a page was misread.
          if (!row.kind) updates.push({ row, partial: DAMAGED });
        }
      }
      if (!ids) check.after = row.id;
    }
    if (finished && check.skipped.length)
      Object.assign(check, {
        ids: check.skipped,
        skipped: [],
        until:
          now.getTime() + Math.min(600_000 * 2 ** check.pass++, 86_400_000),
      });
    else if (finished) state.reading = TEXT_READING;
    state.check = state.reading ? undefined : check;
    db.transaction(() => {
      for (const { row, body, links, partial } of updates) {
        db.prepare(
          "UPDATE reading_content SET links=COALESCE(?,links),partial=? WHERE id=?",
        ).run(links ?? null, partial, row.id);
        if (body !== undefined && !row.kind) {
          db.prepare("DELETE FROM reading_fts WHERE rowid=?").run(row.id);
          db.prepare("INSERT INTO reading_fts(rowid,body) VALUES(?,?)").run(
            row.id,
            body,
          );
        }
        state.partial += Number(partial > 0) - Number(row.partial > 0);
      }
      if (updates.length) state.generation++;
      save();
    });
  }
  async function step(now = new Date()) {
    if (busy || !state.enabled) return status();
    busy = true;
    const before = metrics();
    let correcting = false;
    try {
      const day = now.toISOString().slice(0, 10);
      if (state.day !== day) {
        state.day = day;
        state.reads = 0;
        state.writes = 0;
        if (state.paused === "daily-budget") state.paused = "";
      }
      if (
        state.reads >= dailyThreshold(limits.dailyReads, 15000) ||
        state.writes >= dailyThreshold(limits.dailyWrites, 1500)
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
            comparePaths(a.path, b.path),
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
      if (
        state.reading !== TEXT_READING &&
        (state.paused || (!state.obsolete.length && !state.todo.length))
      ) {
        correcting = true;
        await correct(snapshot, now);
        return status();
      }
      if (state.paused) return status();
      // Delete obsolete index entries in bounded batches. Originals and publication history are untouched.
      if (state.obsolete.length) {
        db.transaction(() => {
          state.obsolete.splice(0, 8).forEach(remove);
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
            dailyThreshold(limits.dailyReads, 1000) ||
          state.writes + measured.writes - before.writes >=
            dailyThreshold(limits.dailyWrites, 1000)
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
        const length = Math.min(file.bytes, limits.fileBytes);
        if (
          state.bytes + length > limits.textBytes ||
          databaseBytes() + length * 5 + 8 * 1024 * 1024 >= databaseLimit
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
        const decoded = decodeText(
          await boundedBody(object.body, length),
          length < file.bytes,
        );
        // A concurrent publication cannot expose new content through an older snapshot.
        const { links, partial } = describe(decoded, {
          kind: Number(html(file.path)),
          truncated: length < file.bytes,
        });
        db.transaction(() => {
          db.prepare(
            "INSERT INTO reading_content(sha,kind,bytes,partial,links) VALUES(?,?,?,?,?)",
          ).run(file.sha256, Number(html(file.path)), length, partial, links);
          const row = db
            .prepare<{ id: number }>(
              "SELECT id FROM reading_content WHERE sha=? AND kind=?",
            )
            .get(file.sha256, Number(html(file.path)))!;
          if (!html(file.path))
            db.prepare("INSERT INTO reading_fts(rowid,body) VALUES(?,?)").run(
              row.id,
              decoded.text,
            );
          state.bytes += length;
          state.indexed++;
          state.partial += Number(partial > 0);
          state.todo.shift();
          state.cursor++;
          state.generation++;
          save();
        });
      }
    } catch (error) {
      const { day, reads, writes } = state;
      Object.assign(
        state,
        // The saved state omits these fields when they are not set.
        { reading: undefined, check: undefined },
        JSON.parse(lastSaved() || "null") || fresh(),
      );
      if (isDailyCorpusQuota(transferFailure(error)))
        // The provider's quota also ends with the day: resume after it.
        Object.assign(state, { day, reads, writes, paused: "daily-budget" });
      else if (correcting) {
        // A failed check does not stop the index, which is otherwise ready. It
        // still counts in the budget of the day, and a pause of the previous
        // day stays lifted.
        Object.assign(state, { day, reads, writes });
        if (state.paused === "daily-budget") state.paused = "";
      } else state.paused = "index-error";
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
      .prepare<{
        sha: string;
        snippet: string;
        bytes: number;
        partial: number;
      }>(
        `SELECT c.sha, snippet(reading_fts,0,'','',' … ',32) snippet,c.bytes,c.partial FROM reading_fts JOIN reading_content c ON c.id=reading_fts.rowid WHERE reading_fts MATCH ? AND c.kind=0 LIMIT 2001`,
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
          partial: file.bytes > row.bytes || row.partial === DAMAGED,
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
    rows: Map<string, { links: string[]; partial: number; bytes: number }>;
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
                partial: r.partial,
                bytes: r.bytes,
              },
            ]),
        ),
      };
    const files = new Map(index.files.map((f) => [composed(f.path), f]));
    path = composed(path);
    const file = files.get(path),
      row =
        file &&
        relationCache.rows.get(file.sha256 + ":" + Number(html(file.path)));
    const outgoing: Relations["outgoing"] = [];
    const roots = access.corpus.linkRoots();
    type Target = NonNullable<ReturnType<typeof resolveDocumentLink>>;
    type LinkState = Relations["outgoing"][number]["state"];
    const linkState = (target: Target, snapshot: string): LinkState => {
      let f =
        snapshot === index.snapshot
          ? files.get(composed(target.path))
          : undefined;
      if (snapshot !== index.snapshot) {
        try {
          f = access.corpus.find(target.path, snapshot) || undefined;
        } catch (error) {
          return error instanceof Error &&
            error.message === "CORPUS_VERSION_PRUNED"
            ? "pruned"
            : "unavailable";
        }
      }
      if (f) {
        if (
          db
            .prepare("SELECT 1 FROM corpus_pruned_content WHERE sha256=?")
            .get(f.sha256)
        )
          return "pruned";
        const key = blobKey(f.sha256);
        return db.prepare("SELECT 1 FROM corpus_blobs WHERE key=?").get(key) ||
          access.hasOriginal?.(key)
          ? "available"
          : "unavailable";
      }
      if (
        (!target.path || target.path.endsWith("/")) &&
        access.corpus.hasFolder(target.path, snapshot)
      )
        return "available";
      // Earlier runs are not read in full: a path which mixes both forms is only
      // recognized as removed when the link is written the same way.
      return db
        .prepare(
          "SELECT 1 FROM corpus_runs r CROSS JOIN corpus_entries e ON e.run_id=r.id AND e.path IN (?,?,?) WHERE r.state='published' AND (r.created_at,r.rowid)<(SELECT created_at,rowid FROM corpus_runs WHERE id=?) LIMIT 1",
        )
        .get(
          target.path,
          composed(target.path),
          target.path.normalize("NFD"),
          snapshot,
        )
        ? "removed"
        : "missing";
    };
    const targets = (row?.links || []).flatMap((href) => {
      const target = resolveDocumentLink(path, href, roots);
      return !target ||
        (composed(target.path) === path &&
          !target.member &&
          (!target.snapshot || target.snapshot === index.snapshot))
        ? []
        : [{ target, snapshot: target.snapshot || index.snapshot! }];
    });
    // Look up one publication at a time: each may need its own list of paths.
    const states = new Map<Target, LinkState>();
    for (const { target, snapshot } of targets.toSorted((a, b) =>
      a.snapshot < b.snapshot ? -1 : Number(a.snapshot > b.snapshot),
    ))
      states.set(target, linkState(target, snapshot));
    for (const { target, snapshot } of targets)
      outgoing.push({
        ...target,
        href:
          corpusUrl(target.path, snapshot) +
          (target.member
            ? `&member=${encodeURIComponent(target.member)}`
            : "") +
          (target.fragment
            ? `&fragment=${encodeURIComponent(target.fragment)}`
            : ""),
        state: states.get(target)!,
      });
    const incoming: Relations["incoming"] = [];
    for (const source of index.files) {
      if (
        composed(source.path) !== path &&
        relationCache.rows
          .get(source.sha256 + ":" + Number(html(source.path)))
          ?.links.some((h) => {
            const ref = resolveDocumentLink(source.path, h, roots);
            return (
              ref &&
              composed(ref.path) === path &&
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
      if (row.links.length >= DOCUMENT_LINK_LIMIT)
        coverage.outgoing.push("link-limit");
      if (row.partial === DAMAGED) coverage.outgoing.push("text-encoding");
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
