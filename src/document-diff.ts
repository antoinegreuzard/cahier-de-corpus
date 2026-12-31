import diffSequences from "@jest/diff-sequences";

type DocumentDifference = {
  kind: "unchanged" | "added" | "removed";
  value: string;
};

/** Beyond this work, a comparison would freeze the page. */
const COMPARISON_LIMIT = 20_000_000;
class TooDifferent extends Error {}

/** Returns null when the versions are too different to be compared quickly. */
export function compareDocumentLines(
  previous: string,
  current: string,
  limit = COMPARISON_LIMIT,
) {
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

  // A line absent from the other version is never common: leave it aside, or
  // rewriting a whole document would take a time quadratic in its length.
  const inPrevious = new Set(previousLines);
  const inCurrent = new Set(currentLines);
  const shared = (lines: string[], other: Set<string>) =>
    lines.flatMap((line, index) => (other.has(line) ? [{ line, index }] : []));
  const left = shared(previousLines, inCurrent);
  const right = shared(currentLines, inPrevious);
  let comparisons = 0;
  try {
    diffSequences(
      left.length,
      right.length,
      (a, b) => {
        if (++comparisons > limit) throw new TooDifferent();
        return left[a].line === right[b].line;
      },
      (length, a, b) => {
        for (let i = 0; i < length; i++) {
          const { line, index } = right[b + i];
          const previousIndex = left[a + i].index;
          appendChanges(previousIndex, index);
          const last = parts.at(-1);
          if (last?.kind === "unchanged") last.value += line;
          else parts.push({ kind: "unchanged", value: line });
          previousOffset = previousIndex + 1;
          currentOffset = index + 1;
        }
      },
    );
  } catch (error) {
    if (error instanceof TooDifferent) return null;
    throw error;
  }
  appendChanges(previousLines.length, currentLines.length);
  return parts;
}
