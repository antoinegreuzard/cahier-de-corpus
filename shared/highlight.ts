import { fold } from "./search.ts";
export function highlightParts(text: string, query = "") {
  const terms = [
    ...new Set(
      fold(query)
        .match(/[\p{L}\p{N}]+/gu)
        ?.slice(0, 8) || [],
    ),
  ].filter((t) => t.length > 1);
  if (!terms.length) return [{ text, marked: false }];
  let normalized = "";
  const positions: number[] = [];
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    const value = fold(char);
    normalized += value;
    for (let j = 0; j < value.length; j++) positions.push(i);
    i += char.length;
  }
  positions.push(text.length);
  const ranges: [number, number][] = [];
  for (const term of terms) {
    let at = 0;
    while (ranges.length < 1000 && (at = normalized.indexOf(term, at)) >= 0) {
      ranges.push([positions[at], positions[at + term.length]]);
      at += term.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const parts: { text: string; marked: boolean }[] = [];
  let start = 0;
  for (const [a, b] of merged) {
    if (a > start) parts.push({ text: text.slice(start, a), marked: false });
    parts.push({ text: text.slice(a, b), marked: true });
    start = b;
  }
  if (start < text.length)
    parts.push({ text: text.slice(start), marked: false });
  return parts;
}
