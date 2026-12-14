import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { openStore } from "../../server/store.ts";
import { createApp } from "../../server/app.ts";
import { readingFixture } from "../helpers/reading-fixture.mjs";
import { formatSamples } from "../helpers/format-fixtures.mjs";
import {
  DOCX_PREVIEW_BYTES,
  TEXT_PREVIEW_BYTES,
} from "../../shared/file-preview.ts";
import { corpusFileUrl } from "../../shared/page-paths.ts";
import { zipEntries } from "../helpers/library-bundle.mjs";

test("authenticated format previews preserve originals, snapshots and ZIP members with bounded reads", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const fixture = readingFixture(store);
  const samples = formatSamples();
  const large = Buffer.alloc(TEXT_PREVIEW_BYTES + 10, 97);
  const entries = [
    ...samples.map((s) => [s.path, s.body]),
    ["large.txt", large],
    ["large.docx", Buffer.alloc(DOCX_PREVIEW_BYTES + 1)],
    ["Formats/over.zip", zipEntries([["large.txt", large.toString("base64")]])],
  ];
  const snapshot = await fixture.publish(entries);
  const reads = [];
  const app = createApp({
    store,
    token: "a".repeat(32),
    viewerToken: "b".repeat(32),
    corpusAccess: {
      ...fixture,
      blobs: {
        get(key, range) {
          reads.push(range);
          return fixture.blobs.get(key, range);
        },
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = await fetch(base + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "b".repeat(32) }),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie").split(";")[0];
  const get = (path, member = "", mode = "preview", auth = true) =>
    fetch(base + corpusFileUrl(path, snapshot, mode, member), {
      headers: auth ? { cookie } : {},
    });
  assert.equal(
    (await get("Formats/rapport.docx", "", "preview", false)).status,
    401,
  );
  for (const sample of samples.filter(
    (s) => !/\.(zip|bin|pt|traineddata|docx)$/.test(s.path),
  )) {
    const r = await get(sample.path);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control"), /no-store/);
    const json = await r.json();
    assert.equal(json.kind, "text");
    assert.equal(json.body, sample.body.replace(/^\ufeff/, ""));
    assert.equal(json.truncated, false);
  }
  for (const member of ["", "rapport.docx"]) {
    const r = await get(
      member ? "Formats/pieces.zip" : "Formats/rapport.docx",
      member,
    );
    assert.equal((await r.json()).kind, "docx");
  }
  assert.equal(
    (await (await get("Formats/pieces.zip", "source.py")).json()).body,
    "print('archive')",
  );
  assert.equal(
    (await (await get("Formats/pieces.zip", "mesures.csv")).json()).kind,
    "text",
  );
  assert.equal(
    (await (await get("Formats/invalid.docx")).json()).kind,
    "unavailable",
  );
  for (const path of [
    "Formats/raw.bin",
    "Formats/model.pt",
    "Formats/ocr.traineddata",
  ])
    assert.equal((await get(path)).status, 415);
  reads.length = 0;
  const partial = await (await get("large.txt")).json();
  assert.equal(partial.body.length, TEXT_PREVIEW_BYTES);
  assert.equal(partial.truncated, true);
  assert.deepEqual(reads, [{ offset: 0, length: TEXT_PREVIEW_BYTES }]);
  reads.length = 0;
  assert.equal((await (await get("large.docx")).json()).kind, "unavailable");
  assert.equal(reads.length, 0);
  assert.equal(
    (await (await get("Formats/over.zip", "large.txt")).json()).kind,
    "unavailable",
  );
  assert.equal(
    (await (await get("Formats/pieces.zip", "missing.txt")).json()).kind,
    "unavailable",
  );
  assert.equal((await get("Formats/mesures.csv", "member.txt")).status, 422);
  const original = await get("Formats/rapport.docx", "", "download");
  assert.match(original.headers.get("content-disposition"), /attachment/);
  assert.deepEqual(
    Buffer.from(await original.arrayBuffer()),
    samples.find((s) => s.path.endsWith("rapport.docx")).body,
  );
  await fixture.publish(
    entries.map(([p, b]) => [
      p,
      p === "Formats/source.txt" ? "nouvelle version" : b,
    ]),
  );
  assert.equal(
    (await (await get("Formats/source.txt")).json()).body,
    "Échantillon de texte",
  );
  const current = await fetch(
    base + corpusFileUrl("Formats/source.txt", "", "preview"),
    { headers: { cookie } },
  );
  assert.equal((await current.json()).body, "nouvelle version");
});
