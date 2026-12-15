import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import {
  collectCorpus,
  collectorPartBytes,
} from "../../scripts/collect-corpus.ts";

const origin = "https://demo.example.test";
const token = "private-collector-test-token-123456";
const entry = (id, bytes) => ({
  id,
  path: id,
  revision: "fixture-revision",
  modifiedAt: "2026-03-16T13:00:00Z",
  mime: null,
  bytes,
});

test("collector resumes at acknowledged parts, retries safely, checks hashes and skips empty files", async () => {
  const content = Buffer.alloc(2 * collectorPartBytes + 3);
  content.fill(13, 0, collectorPartBytes);
  content.fill(29, collectorPartBytes, 2 * collectorPartBytes);
  content.fill(47, 2 * collectorPartBytes);
  const files = [
    entry("folders/note.txt", content.length),
    entry("zero.md", 0),
  ];
  const sent = [];
  const delays = [];
  let inventories = 0;
  const source = {
    kind: "directory",
    identity: "fixture",
    async inventory() {
      inventories++;
      return files;
    },
    async open(file) {
      assert.equal(file.id, files[0].id);
      return new Blob([content]).stream();
    },
  };
  const response = await collectCorpus({
    origin,
    token,
    source,
    wait: async (time) => delays.push(time),
    async fetcher(url, options) {
      assert.equal(url.origin, origin);
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.equal(options.redirect, "manual");
      switch (url.pathname) {
        case "/api/corpus-ingest/begin":
          assert.equal(options.method, "POST");
          assert.deepEqual(JSON.parse(Buffer.from(options.body)), { files });
          return Response.json({
            runId: "existing-run",
            missing: [
              { id: files[0].id, fileId: "file-1", nextPart: 1 },
              { id: files[1].id, fileId: "file-2", nextPart: 0 },
            ],
            ready: false,
          });
        case "/api/corpus-ingest/part": {
          assert.equal(options.method, "PUT");
          assert.equal(url.searchParams.get("run"), "existing-run");
          assert.equal(url.searchParams.get("file"), "file-1");
          const index = Number(url.searchParams.get("part"));
          const part = content.subarray(
            index * collectorPartBytes,
            (index + 1) * collectorPartBytes,
          );
          const checksum = createHash("sha256").update(part).digest("hex");
          assert.equal(url.searchParams.get("sha256"), checksum);
          assert.deepEqual(Buffer.from(options.body), part);
          sent.push(index);
          if (sent.length === 1)
            return new Response(null, {
              status: 429,
              headers: { "Retry-After": "1" },
            });
          if (sent.length === 2)
            return new Response(null, {
              status: 409,
              headers: { "Retry-After": "2" },
            });
          return Response.json({ nextPart: index + 1 });
        }
        case "/api/corpus-ingest/finish":
          assert.equal(options.method, "POST");
          assert.equal(inventories, 2);
          assert.deepEqual(JSON.parse(Buffer.from(options.body)), {
            runId: "existing-run",
            files,
          });
          return Response.json({ ready: false, queued: true });
        default:
          assert.fail("Unexpected endpoint");
      }
    },
  });
  assert.deepEqual(sent, [1, 1, 1, 2]);
  assert.deepEqual(delays, [1000, 2000]);
  assert.deepEqual(response, { ready: false, queued: true });
});

test("collector reports the storage budget error without retransmitting", async () => {
  let attempts = 0;
  await assert.rejects(
    collectCorpus({
      origin,
      token,
      source: { kind: "directory", inventory: async () => [entry("file", 1)] },
      async fetcher() {
        attempts++;
        return new Response(null, { status: 507 });
      },
    }),
    /CORPUS_STORAGE_BUDGET_REACHED/,
  );
  assert.equal(attempts, 1);
});

test("collector compresses large inventories and stops before finish if the source changed", async () => {
  const entries = Array.from({ length: 600 }, (_, index) =>
    entry(`folder/${"x".repeat(900)}-${index}.md`, 0),
  );
  let inventory = 0;
  const paths = [];
  await assert.rejects(
    () =>
      collectCorpus({
        origin,
        token,
        source: {
          kind: "directory",
          identity: "fixture",
          async inventory() {
            return inventory++ ? entries.slice(1) : entries;
          },
        },
        async fetcher(url, { body, headers }) {
          paths.push(url.pathname);
          assert.equal(headers["Content-Encoding"], "gzip");
          assert.deepEqual(JSON.parse(gunzipSync(body)), { files: entries });
          return Response.json({ runId: "known", missing: [], ready: true });
        },
      }),
    /SOURCE_CHANGED_REINVENTORY_REQUIRED/,
  );
  assert.deepEqual(paths, ["/api/corpus-ingest/begin"]);
});

test("collector does not follow a backend redirect or send its token over remote HTTP", async () => {
  const source = {
    kind: "directory",
    async inventory() {
      return [entry("file.md", 1)];
    },
  };
  let requests = 0;
  const fetcher = async (_url, request) => {
    requests++;
    assert.equal(request.redirect, "manual");
    return Response.redirect("https://elsewhere.example.test");
  };
  await assert.rejects(
    () => collectCorpus({ origin, token, source, fetcher }),
    /CORPUS_COLLECT_HTTP_302/,
  );
  await assert.rejects(
    () =>
      collectCorpus({ origin: "http://example.test", token, source, fetcher }),
    /CORPUS_COLLECT_BACKEND_ORIGIN_REQUIRED/,
  );
  assert.equal(requests, 1);
});
