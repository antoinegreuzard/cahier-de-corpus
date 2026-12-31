import test from "node:test";
import assert from "node:assert/strict";
import { compareDocumentLines } from "../../src/document-diff.ts";

test("document comparison preserves line endings and blank context", () => {
  for (const newline of ["\n", "\r\n"]) {
    const header = `# Carnet${newline}${newline}`;
    const previousLine = `Première observation.${newline}`;
    const currentLine = `Observation corrigée.${newline}`;
    const finalLine = "Dernière note.";

    assert.deepEqual(
      compareDocumentLines(
        header + previousLine + finalLine,
        header + currentLine + finalLine,
      ),
      [
        { kind: "unchanged", value: header },
        { kind: "removed", value: previousLine },
        { kind: "added", value: currentLine },
        { kind: "unchanged", value: finalLine },
      ],
    );
  }
});

test("comparison chunks reconstruct both exact document versions", () => {
  for (const [previous, current] of [
    ["Note\n", "Note"],
    ["Note", "Note\n"],
    ["Carnet\r\n\r\nNote\n", "Carnet\nNote\n\n"],
    ["", "Texte\n\n"],
    ["Texte\r\n\r\n", ""],
  ]) {
    const parts = compareDocumentLines(previous, current);
    assert.ok(parts.some(({ kind }) => kind !== "unchanged"));
    assert.equal(
      parts
        .filter(({ kind }) => kind !== "added")
        .map(({ value }) => value)
        .join(""),
      previous,
    );
    assert.equal(
      parts
        .filter(({ kind }) => kind !== "removed")
        .map(({ value }) => value)
        .join(""),
      current,
    );
  }
});

test("rewriting a long document does not freeze the comparison", () => {
  const lines = Array.from({ length: 40_000 }, (_, i) => `${i},valeur\n`);
  const previous = lines.join("");
  const current = previous.replaceAll("valeur", "mesure");
  // Without setting aside the lines found in one version only, this goes far
  // beyond the limit.
  assert.deepEqual(compareDocumentLines(previous, current), [
    { kind: "removed", value: previous },
    { kind: "added", value: current },
  ]);
});

test("a comparison that would take too long is refused", () => {
  const lines = Array.from({ length: 40_000 }, (_, i) => `${i}\n`);
  const reversed = lines.toReversed().join("");
  assert.equal(compareDocumentLines(lines.join(""), reversed), null);
  assert.ok(compareDocumentLines("a\nb\nc\n", "c\nb\na\n"));
});
