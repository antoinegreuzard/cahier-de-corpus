import diffSequences from "@jest/diff-sequences";

type DocumentDifference = {
  kind: "unchanged" | "added" | "removed";
  value: string;
};

export function compareDocumentLines(previous: string, current: string) {
  // Keep each line ending with its text, including CRLF and blank lines.
  const previousLines = previous.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const currentLines = current.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const parts: DocumentDifference[] = [];
  let previousOffset = 0;
  let currentOffset = 0;

  function appendPart(
    kind: DocumentDifference["kind"],
    lines: string[],
    start: number,
    end: number,
  ) {
    if (start < end)
      parts.push({ kind, value: lines.slice(start, end).join("") });
  }

  function appendChanges(previousEnd: number, currentEnd: number) {
    appendPart("removed", previousLines, previousOffset, previousEnd);
    appendPart("added", currentLines, currentOffset, currentEnd);
  }

  diffSequences(
    previousLines.length,
    currentLines.length,
    (previousIndex, currentIndex) =>
      previousLines[previousIndex] === currentLines[currentIndex],
    (commonLength, previousStart, currentStart) => {
      appendChanges(previousStart, currentStart);
      previousOffset = previousStart + commonLength;
      currentOffset = currentStart + commonLength;
      appendPart("unchanged", currentLines, currentStart, currentOffset);
    },
  );
  appendChanges(previousLines.length, currentLines.length);
  return parts;
}
