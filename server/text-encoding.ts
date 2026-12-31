export type DecodedText = {
  text: string;
  encoding: "utf-8" | "utf-16le" | "utf-16be";
  /** False when bytes were replaced because they do not match the encoding. */
  valid: boolean;
  /** True when U+0000, which PostgreSQL refuses, was removed from the text. */
  hadNul: boolean;
};

export const withoutNul = (text: string) => text.replaceAll("\0", "");

function markedEncoding(bytes: Uint8Array): DecodedText["encoding"] {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return "utf-8";
}

/** The only reading of a text file, shared by previews, search and notes. */
export function decodeText(bytes: Uint8Array, truncated = false): DecodedText {
  const encoding = markedEncoding(bytes);
  // A bounded prefix can end inside a character. Keep only complete ones.
  const decode = (fatal: boolean) =>
    new TextDecoder(encoding, { fatal, ignoreBOM: false }).decode(bytes, {
      stream: truncated,
    });
  let raw: string;
  let valid = true;
  try {
    raw = decode(true);
  } catch {
    raw = decode(false);
    valid = false;
  }
  const text = withoutNul(raw);
  return { text, encoding, valid, hadNul: text.length < raw.length };
}

/** An index that lost characters of its document must not pass for complete. */
export const isDamaged = ({ valid, hadNul }: DecodedText) => !valid || hadNul;
