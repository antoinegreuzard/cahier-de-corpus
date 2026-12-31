import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { openStore } from "../../server/store.ts";
import { createBackend } from "../../scripts/library-sync/backend.ts";
import {
  synchronize,
  nextSyncAt,
  sha256,
} from "../../scripts/library-sync/core.ts";
import {
  folderUrl,
  sourceKey,
  sourceUrl,
} from "../../scripts/library-sync/scope.ts";
import {
  DEMO_CORPUS_FOLDER_ID,
  DEMO_CORPUS_FOLDER_PATH,
} from "../../shared/corpus.ts";
import { LEGACY_LIBRARY_IMPORT_ORIGIN } from "../../shared/branding.ts";
import { SCOPE } from "../helpers/library-bundle.mjs";

const FOLDER_URL = folderUrl(DEMO_CORPUS_FOLDER_ID);
const BACKEND_URL = "https://worker.example.test";
const storage = {
  backendUrl: BACKEND_URL,
  accountId: "0".repeat(32),
  namespaceId: "1".repeat(32),
  objectId: "2".repeat(64),
  scope: SCOPE,
};

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "cahier-library-sync-"));
  const registryPath = join(directory, "registry.json");
  const store = openStore(":memory:");
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const records = SCOPE.map((s, i) => ({
    sourceKey: sourceKey(s.libraryId),
    filename: s.filename,
    title: `Document ${i}`,
    category: s.category,
    status: "a_verifier",
    sourceUrl: sourceUrl(s.libraryId),
    origin: LEGACY_LIBRARY_IMPORT_ORIGIN,
    content: `# Document ${i}\nOriginal ${i}`,
  }));
  store.import(records);
  const snapshot = {
    provider: "chatgpt-library",
    folderUrl: FOLDER_URL,
    evidence: "Synthetic adapter for tests only",
    originals: SCOPE.map((s, i) => ({
      libraryId: s.libraryId,
      filename: s.filename,
      path: `${DEMO_CORPUS_FOLDER_PATH}/${s.filename}`,
      bytes: Buffer.from(records[i].content),
      size: Buffer.byteLength(records[i].content),
      revision: null,
      sourceDate: null,
    })),
  };
  const calls = [];
  const faults = {
    loseAck: false,
    readFailsAfterWrite: false,
    corruptResponse: false,
    rejectWrite: false,
    rejectAfterFirstWrite: false,
  };
  let writes = 0;
  const adminToken = "test-admin-".repeat(4),
    cloudflareToken = "test-cloudflare-token";
  const request = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.redirect, "error");
    const isBackend = url.startsWith(BACKEND_URL + "/api/");
    assert.equal(
      options.headers.authorization,
      `Bearer ${isBackend ? adminToken : cloudflareToken}`,
    );
    if (url.endsWith("/api/access"))
      return Response.json({ role: "admin", allowed: true });
    if (url.endsWith("/query/v2")) {
      if (faults.readFailsAfterWrite && writes)
        throw new Error(`Remote error ${adminToken}`);
      const { queries } = JSON.parse(options.body);
      const results = queries.map((q) => {
        assert.match(q.sql, /^SELECT /);
        const rows = store.db.prepare(q.sql).all(...(q.params || []));
        const columns = Object.keys(rows[0] || {});
        return {
          columns,
          rows: rows.map((r) => columns.map((c) => r[c])),
          meta: { rows_written: 0 },
        };
      });
      return Response.json({ result: { results } });
    }
    if (url.endsWith("/api/admin/import")) {
      assert.doesNotMatch(options.headers["user-agent"], /read-only/);
      if (faults.rejectWrite || (faults.rejectAfterFirstWrite && writes === 1))
        return Response.json({ error: adminToken }, { status: 403 });
      const body = JSON.parse(options.body);
      assert.equal(body.historical, true);
      writes++;
      const result = store.import(body.documents, new Date(), {
        historical: body.historical,
      });
      if (faults.loseAck) throw new Error(`Connection lost ${adminToken}`);
      return faults.corruptResponse
        ? Response.json({ added: 1, updated: 0, unchanged: 0 })
        : Response.json(result);
    }
    if (url.endsWith("/api/overview"))
      return Response.json({ nextPublication: "2026-10-24T18:00:00Z" });
    throw new Error("Unexpected URL");
  };
  const backend = createBackend({
    ...storage,
    adminToken,
    cloudflareToken,
    request,
  });
  const source = { readCurrent: async () => snapshot };
  const change = (index, text, revision = null) => {
    Object.assign(snapshot.originals[index], {
      bytes: Buffer.from(text),
      size: Buffer.byteLength(text),
      revision,
    });
  };
  return {
    registryPath,
    store,
    records,
    snapshot,
    backend,
    source,
    change,
    calls,
    faults,
    writes: () => writes,
    run: (apply = true) =>
      synchronize({
        source,
        backend,
        folderUrl: FOLDER_URL,
        scope: SCOPE,
        registryPath,
        apply,
      }),
    ledger: () => JSON.parse(readFileSync(registryPath, "utf8")),
    adminToken,
  };
}

test("unchanged originals remain silent and missing Library versions/dates stay null", async (t) => {
  const f = fixture(t);
  const result = await f.run();
  assert.equal(result.notify, false);
  assert.equal(result.operations.length, 4);
  assert.ok(
    result.operations.every(
      (o) => o.action === "unchanged" && o.sourceRevision === null,
    ),
  );
  assert.equal(f.writes(), 0);
  assert.equal(statSync(f.registryPath).mode & 0o777, 0o600);
  assert.equal(f.store.pendingCount(), 4);
  assert.equal(f.store.publications().length, 0);
});

test("new bytes become a verified version; replay and historical content never duplicate", async (t) => {
  const f = fixture(t);
  const bytes = "é\r\n" + "x".repeat(300000); // multiple chunks, no fabricated final LF
  f.change(0, bytes, "verified-library-version-2");
  assert.equal((await f.run(false)).operations[0].action, "planned");
  assert.equal(f.writes(), 0);
  const result = await f.run();
  assert.equal(result.notify, true);
  const revision = (await f.backend.inspect()).revisions.find(
    (r) => r.version === 2,
  );
  assert.equal(revision.fileSha256, sha256(Buffer.from(bytes)));
  assert.equal(revision.bytes, Buffer.byteLength(bytes));
  assert.equal(revision.sourceRevision, "verified-library-version-2");
  assert.equal(revision.sourceDate, null);
  assert.equal(revision.status, "a_verifier");
  assert.equal(revision.publicationId, null);
  await f.run();
  f.change(0, f.records[0].content);
  await f.run();
  assert.equal(f.writes(), 1);
  assert.equal((await f.backend.inspect()).revisions.length, 5);
  assert.equal(f.store.publications().length, 0);
});

test("lost acknowledgement is reconciled against stored bytes without a second POST", async (t) => {
  const f = fixture(t);
  f.change(1, "A changed original");
  f.faults.loseAck = true;
  const result = await f.run();
  assert.equal(result.operations[1].action, "reconciled");
  assert.equal(f.writes(), 1);
  assert.equal(f.ledger().pending, null);
});

test("interrupted readback keeps an intent; next process inspects before replay", async (t) => {
  const f = fixture(t);
  f.change(2, "Changed journal");
  f.faults.readFailsAfterWrite = true;
  await assert.rejects(f.run(), /NETWORK_RESULT_UNCERTAIN/);
  assert.ok(f.ledger().pending);
  assert.doesNotMatch(
    readFileSync(f.registryPath, "utf8"),
    new RegExp(f.adminToken),
  );
  f.faults.readFailsAfterWrite = false;
  const result = await f.run();
  assert.equal(result.operations[0].action, "reconciled");
  assert.equal(f.writes(), 1);
  assert.equal(f.ledger().pending, null);
});

test("uncommitted uncertain request is not retried until a later run rereads unchanged heads", async (t) => {
  const f = fixture(t);
  f.change(0, "A new audit");
  f.faults.rejectWrite = true;
  await assert.rejects(f.run(), /IMPORT_BACKEND_HTTP_403_READBACK_MISSING/);
  assert.ok(f.ledger().pending);
  assert.equal(
    f.calls.filter((c) => c.url.endsWith("/api/admin/import")).length,
    1,
  );
  f.faults.rejectWrite = false;
  await f.run();
  assert.equal(f.writes(), 1);
});

test("changed head during an uncertain request requires intervention", async (t) => {
  const f = fixture(t);
  f.change(0, "Intended audit");
  f.faults.rejectWrite = true;
  await assert.rejects(f.run());
  f.store.import([{ ...f.records[0], content: "Concurrent different update" }]);
  await assert.rejects(f.run(), /AMBIGUOUS_IMPORT_INTERVENTION_REQUIRED/);
  assert.equal(
    f.calls.filter((c) => c.url.endsWith("/api/admin/import")).length,
    1,
  );
});

test("same source revision with different content stops", async (t) => {
  const f = fixture(t);
  f.change(0, "First update", "rev-2");
  await f.run();
  f.change(0, "Conflicting update", "rev-2");
  await assert.rejects(f.run(), /SOURCE_REVISION_CONTENT_CONFLICT/);
  assert.equal(f.writes(), 1);
});

test("conflict in the last source blocks the whole snapshot before its first write", async (t) => {
  const f = fixture(t);
  f.change(3, "Verified plan update", "plan-rev-2");
  await f.run();
  f.change(0, "New audit");
  f.change(3, "Different bytes under the same revision", "plan-rev-2");
  await assert.rejects(f.run(), /SOURCE_REVISION_CONTENT_CONFLICT/);
  assert.equal(f.writes(), 1);
});

test("whole snapshot is validated before writing: wrong folder, paths, IDs, missing bytes and oversize", async (t) => {
  for (const mutate of [
    (s) => {
      s.folderUrl = "https://chatgpt.com/library/share/a-different-folder";
    },
    (s) => {
      s.originals[3].path = "/Corpus/Archives/old.md";
    },
    (s) => {
      s.originals[3].libraryId = s.originals[0].libraryId;
    },
    (s) => {
      s.originals[3].bytes = "extracted text";
    },
    (s) => {
      s.originals[3].size++;
    },
    (s) => {
      s.originals[3].bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
      s.originals[3].size = s.originals[3].bytes.length;
    },
  ]) {
    const f = fixture(t);
    f.change(0, "Would otherwise import");
    mutate(f.snapshot);
    await assert.rejects(f.run());
    assert.equal(f.writes(), 0);
  }
});

test("identity collisions and corrupted stored bytes stop before import", async (t) => {
  const f = fixture(t);
  f.store.import([{ ...f.records[0], sourceKey: "a-different-identity" }]);
  await assert.rejects(f.run(), /DATABASE_IDENTITY_MISMATCH/);
  assert.equal(f.writes(), 0);
  const g = fixture(t);
  g.store.db
    .prepare("UPDATE revision_chunks SET data=? WHERE revision_id=1")
    .run(Buffer.from("corrupt"));
  await assert.rejects(g.run(), /STORED_INTEGRITY_MISMATCH/);
  assert.equal(g.writes(), 0);
});

test("shared registry lock excludes concurrent executions", async (t) => {
  const f = fixture(t);
  let release, entered;
  const ready = new Promise((r) => {
    entered = r;
  });
  const blocked = new Promise((r) => {
    release = r;
  });
  f.source.readCurrent = async () => {
    entered();
    await blocked;
    return f.snapshot;
  };
  const first = f.run();
  await ready;
  await assert.rejects(f.run(), /SYNC_LOCKED_INTERVENTION_REQUIRED/);
  release();
  await first;
});

test("registry corruption never silently starts a new history", async (t) => {
  const f = fixture(t);
  writeFileSync(f.registryPath, "not-json");
  await assert.rejects(f.run());
  assert.equal(f.writes(), 0);
  assert.equal(readFileSync(f.registryPath, "utf8"), "not-json");
});

test("an incomplete persisted intent is not silently discarded", async (t) => {
  const f = fixture(t);
  await f.run();
  const ledger = f.ledger();
  ledger.pending = {};
  writeFileSync(f.registryPath, JSON.stringify(ledger));
  await assert.rejects(f.run(), /INVALID_REGISTRY/);
  assert.deepEqual(f.ledger().pending, {});
  assert.equal(f.writes(), 0);
});

test("HTTPS client refuses redirects, scopes credentials and suppresses response secrets", async () => {
  const token = "private-fixture-token-".repeat(2);
  const backend = createBackend({
    ...storage,
    adminToken: token,
    cloudflareToken: "cf-fixture",
    request: async (_url, options) => {
      assert.equal(options.redirect, "error");
      return new Response(token, {
        status: 302,
        headers: { location: "https://other.example" },
      });
    },
  });
  await assert.rejects(
    backend.inspect(),
    (error) =>
      error.message === "BACKEND_HTTP_302" && !error.message.includes(token),
  );
});

test("CLI refuses live synchronization without an original-download adapter", () => {
  const result = spawnSync(
    process.execPath,
    [
      resolve("scripts/library-sync.ts"),
      "--apply",
      "--registry",
      "/tmp/unused-registry.json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LIBRARY_ADAPTER_MISSING/);
  assert.equal(result.stdout, "");
});

test("CLI requires the injected admin secret and never falls back to a local token file", () => {
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/library-sync.ts"), "--inspect"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        CAHIER_ADMIN_TOKEN: "",
        CAHIER_ADMIN_TOKEN_FILE: "/does-not-exist/obsolete-token",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ADMIN_TOKEN_ENV_REQUIRED/);
  assert.equal(result.stdout, "");
});

test("19:30 Paris proposal handles both DST transitions and never schedules itself", () => {
  assert.equal(
    nextSyncAt(new Date("2026-10-24T17:29:00Z")),
    "2026-10-24T17:30:00.000Z",
  );
  assert.equal(
    nextSyncAt(new Date("2026-10-24T17:30:00Z")),
    "2026-10-25T18:30:00.000Z",
  );
  assert.equal(
    nextSyncAt(new Date("2026-03-28T18:30:00Z")),
    "2026-03-29T17:30:00.000Z",
  );
});

test("a failure on the second original preserves the first commit and resumes without duplicating it", async (t) => {
  const f = fixture(t);
  f.change(0, "First changed original");
  f.change(1, "Second changed original");
  f.faults.rejectAfterFirstWrite = true;
  await assert.rejects(f.run(), /IMPORT_BACKEND_HTTP_403_READBACK_MISSING/);
  assert.equal(f.writes(), 1);
  assert.ok(f.ledger().pending);
  let revisions = (await f.backend.inspect()).revisions;
  assert.equal(revisions.length, 5);
  assert.equal(revisions.filter((r) => r.version === 2).length, 1);
  f.faults.rejectAfterFirstWrite = false;
  await f.run();
  assert.equal(f.writes(), 2);
  assert.equal(f.ledger().pending, null);
  revisions = (await f.backend.inspect()).revisions;
  assert.equal(revisions.length, 6);
  assert.equal(revisions.filter((r) => r.version === 2).length, 2);
  assert.equal(f.store.publications().length, 0);
  const replay = await f.run();
  assert.equal(replay.notify, false);
  assert.equal(f.writes(), 2);
});

test("a stored title with U+0000 does not stop the synchronization", async (t) => {
  const f = fixture(t);
  const row = f.store.db
    .prepare(
      `SELECT r.id,r.title,r.category,r.status,r.source_date sourceDate,r.source_url sourceUrl,
        r.origin,r.filename FROM revisions r JOIN documents d ON d.id=r.document_id
        WHERE d.source_key=? ORDER BY r.version LIMIT 1`,
    )
    .get(f.records[0].sourceKey);
  const { id, ...metadata } = { ...row, title: `${row.title}\0` };
  const data = Buffer.concat(
    f.store.db
      .prepare(
        "SELECT data FROM revision_chunks WHERE revision_id=? ORDER BY position",
      )
      .all(id)
      .map((chunk) => chunk.data),
  );
  // The title and the fingerprint an earlier version stored.
  f.store.db
    .prepare("UPDATE revisions SET title=?, hash=? WHERE id=?")
    .run(
      metadata.title,
      createHash("sha256")
        .update(JSON.stringify(metadata))
        .update(data)
        .digest("hex"),
      id,
    );
  await f.run();
  assert.equal(f.writes(), 0);
});
