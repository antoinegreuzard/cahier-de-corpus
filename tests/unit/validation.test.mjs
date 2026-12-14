import test from "node:test";
import assert from "node:assert/strict";
import { validateRecord, MAX_FILE_SIZE } from "../../server/archive.ts";
const valid = {
  sourceKey: "épreuves/suivi.md",
  filename: "suivi.md",
  content: "# Relevé\nObservation à vérifier.",
};

test("document validation rejects missing content, malformed metadata and unsafe source paths", async (t) => {
  const invalid = [
    null,
    {},
    { ...valid, content: undefined },
    { ...valid, sourceKey: "/root.md" },
    { ...valid, sourceKey: "a\nfile.md" },
    { ...valid, sourceKey: "a".repeat(501) },
    { ...valid, sourceKey: "../suivi.md" },
    { ...valid, category: "inconnue" },
    { ...valid, status: "traduit" },
    { ...valid, sourceDate: "2026-02-30" },
    { ...valid, sourceDate: "2026-10-24oops" },
    { ...valid, sourceDate: 20261024 },
    { ...valid, sourceUrl: "javascript:alert(1)" },
    { ...valid, sourceUrl: "https://user:password@example.org" },
    { ...valid, sourceUrl: "pas une URL" },
    { ...valid, dataBase64: "???" },
  ];
  for (let i = 0; i < invalid.length; i++)
    await t.test(`cas invalide ${i + 1}`, () =>
      assert.throws(() => validateRecord(invalid[i])),
    );
});
test("exact text, original bytes and scientific uncertainty are preserved", () => {
  const r = validateRecord(valid);
  assert.equal(r.title, "Relevé");
  assert.equal(r.status, "a_verifier");
  assert.equal(r.body, valid.content);
  assert.equal(r.sourceDate, null);
  assert.equal(r.sourceUrl, null);
  const binary = Buffer.from([0, 255, 128, 42]);
  const b = validateRecord({
    sourceKey: "scan.pdf",
    dataBase64: binary.toString("base64"),
    sourceDate: "2024-02-29",
    sourceUrl: "https://example.org/source",
  });
  assert.deepEqual(b.blob, binary);
  assert.equal(b.body, "");
  assert.throws(
    () => validateRecord({ ...valid, content: "x".repeat(MAX_FILE_SIZE + 1) }),
    /10 Mo/,
  );
});
