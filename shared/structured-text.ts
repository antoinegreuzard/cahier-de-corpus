// Preserve the original number/string tokens (notably integers beyond 2^53).
// JSON.parse is used only to validate syntax, never to reserialize the value.
export function prettyJson(source: string) {
  try {
    JSON.parse(source);
  } catch {
    return null;
  }
  let depth = 0,
    quoted = false,
    escaped = false,
    output = "";
  const line = () => "\n" + "  ".repeat(Math.min(depth, 24));
  for (const c of source) {
    if (quoted) {
      output += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
      output += c;
    } else if (c === "{" || c === "[") {
      depth++;
      output += c + line();
    } else if (c === "}" || c === "]") {
      depth--;
      output += line() + c;
    } else if (c === ",") output += c + line();
    else if (c === ":") output += ": ";
    else if (!/\s/.test(c)) output += c;
    if (output.length > 2 * 1024 * 1024) return null;
  }
  return output;
}
