import test from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../server/store.ts";
import { contentIndex, INDEX_LIMITS } from "../../server/content-index.ts";
import { readingFixture } from "../helpers/reading-fixture.mjs";
import {
  indexPresentation,
  relationCoverageMessages,
} from "../../src/index-presentation.ts";

test("coverage distinguishes file progress, shared contents, text truncation and link limits without reading originals again", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const access = readingFixture(store),
    reading = contentIndex(store, access);
  const duplicate = "Same content [reference](target.md)";
  await access.publish([
    ["target.md", "# Target"],
    ["a.md", duplicate],
    ["b.md", duplicate],
    ["large.md", "[target](target.md) " + "x".repeat(INDEX_LIMITS.fileBytes)],
    [
      "links.md",
      "captext " +
        Array.from({ length: 256 }, (_, i) => `[ref](missing${i}.md)`).join(
          " ",
        ),
    ],
    ["image.png", "not eligible"],
  ]);
  reading.configure(true);
  await reading.step();
  const status = reading.status();
  assert.equal(status.complete, true);
  assert.equal(status.total, 5);
  assert.equal(status.cursor, 5);
  assert.equal(status.indexed, 4);
  assert.equal(status.partial, 2);
  access.blobs.get = () => {
    throw new Error("Must not read originals");
  };
  const target = reading.relations("target.md");
  assert.deepEqual(target.coverage.outgoing, []);
  assert.deepEqual(target.coverage.incoming, ["corpus-partial"]);
  assert.equal(target.partial, false);
  assert.match(
    relationCoverageMessages(target, "incoming").join(" "),
    /Certaines mentions peuvent manquer/,
  );
  assert.doesNotMatch(
    relationCoverageMessages(target, "incoming").join(" "),
    /s’enrichissent|pas terminé/,
  );
  assert.deepEqual(reading.relations("large.md").coverage.outgoing, [
    "text-limit",
  ]);
  assert.deepEqual(reading.relations("links.md").coverage.outgoing, [
    "link-limit",
  ]);
  assert.equal(reading.search("captext").hits[0].partial, false);
  assert.deepEqual(reading.relations("image.png").coverage.outgoing, [
    "unsupported-format",
  ]);
  assert.match(indexPresentation(status).label, /Traitement terminé/);
  reading.configure(false);
  assert.equal(reading.status().complete, true);
  assert.match(
    indexPresentation(reading.status()).description,
    /prochaines publications est suspendue/,
  );
  store.db
    .prepare("UPDATE reading_content SET partial=1 WHERE sha=?")
    .run(access.corpus.find("target.md").sha256);
  const old = contentIndex(store, access).relations("target.md");
  assert.deepEqual(old.coverage.outgoing, ["legacy-partial"]);
  assert.match(relationCoverageMessages(old, "outgoing")[0], /cause exacte/);
});

test("mention caps and historical coverage remain cumulative without implying a finished index is still running", async (t) => {
  const store = openStore();
  t.after(() => store.close());
  const access = readingFixture(store),
    reading = contentIndex(store, access);
  const files = [
    ["target.md", "target"],
    ...Array.from({ length: 101 }, (_, i) => [
      `ref${i}.md`,
      `Reference ${i} [target](target.md)`,
    ]),
  ];
  const previous = await access.publish(files);
  reading.configure(true);
  await reading.step();
  assert.ok(
    reading.relations("target.md").coverage.incoming.includes("processing"),
  );
  while (!reading.status().complete) await reading.step();
  assert.deepEqual(reading.relations("target.md").coverage.incoming, [
    "mentions-limit",
  ]);
  await access.publish([...files, ["new.md", "new"]]);
  assert.ok(
    reading.relations("new.md").coverage.outgoing.includes("not-analyzed"),
  );
  reading.configure(false);
  const paused = reading.relations("new.md");
  assert.match(
    relationCoverageMessages(paused, "incoming").join(" "),
    /pas terminé/,
  );
  reading.configure(true);
  while (!reading.status().complete) await reading.step();
  const historical = reading.relations("target.md", previous);
  assert.deepEqual(historical.coverage.incoming, [
    "different-snapshot",
    "mentions-limit",
  ]);
  assert.equal(
    reading.search("Reference", previous).status.snapshotCurrent,
    false,
  );
});

test("coverage wording handles legacy responses and every pause without promising completion of truncated content", () => {
  const status = {
    enabled: true,
    indexed: 1,
    partial: 1,
    complete: false,
    paused: "",
    day: "2026-10-27",
    limits: INDEX_LIMITS,
  };
  for (const paused of [
    "daily-budget",
    "storage-budget",
    "original-unavailable",
    "index-error",
    "unknown",
  ])
    assert.ok(indexPresentation({ ...status, paused }).description);
  assert.match(
    indexPresentation({ ...status, day: "invalid", paused: "daily-budget" })
      .description,
    /prochain renouvellement/,
  );
  assert.match(
    indexPresentation({ ...status, enabled: false, indexed: 0 }).label,
    /activer/,
  );
  assert.match(
    indexPresentation({ ...status, snapshotCurrent: false }).description,
    /publication/,
  );
  assert.match(
    indexPresentation({ ...status, cleanupPending: true }).description,
    /se termine/,
  );
  assert.match(
    relationCoverageMessages({ analyzed: false }, "outgoing")[0],
    /pas été analysés/,
  );
  assert.match(
    relationCoverageMessages({ analyzed: true, partial: true }, "outgoing")[0],
    /ancienne/,
  );
  assert.deepEqual(
    relationCoverageMessages({ analyzed: true, partial: false }, "outgoing"),
    [],
  );
  assert.match(
    relationCoverageMessages({ incomingPartial: true }, "incoming")[0],
    /cause/,
  );
  assert.deepEqual(
    relationCoverageMessages({ incomingPartial: false }, "incoming"),
    [],
  );
  assert.match(
    relationCoverageMessages(
      { coverage: { incoming: ["scan-limit"], index: status } },
      "incoming",
    )[0],
    /références parcourues/,
  );
});
