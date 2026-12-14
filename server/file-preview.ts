import { SaxesParser } from "saxes";
import {
  DOCX_XML_BYTES,
  type DocBlock,
  type DocParagraph,
  type DocRun,
  type FilePreview,
} from "../shared/file-preview.ts";
import { inspectCorpusZip } from "./corpus-zip.ts";

export function textPreview(bytes: Buffer, truncated: boolean): FilePreview {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  try {
    // A bounded prefix can end inside a multibyte character. Keep only complete
    // characters; never silently replace an invalid encoding in the original.
    const body = new TextDecoder(encoding, {
      fatal: true,
      ignoreBOM: false,
    }).decode(bytes, {
      stream: truncated,
    });
    // Intentional detection of non-text control bytes in a decoded file.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body))
      return {
        kind: "unavailable",
        reason:
          "Ce fichier contient des données binaires. Téléchargez l’original pour l’ouvrir avec son logiciel.",
      };
    return { kind: "text", body, truncated, encoding: encoding.toUpperCase() };
  } catch {
    return {
      kind: "unavailable",
      reason:
        "L’encodage de ce texte n’est pas reconnu (UTF-8 ou UTF-16 attendus). Téléchargez l’original pour le lire sans altération.",
    };
  }
}

type Xml = { name: string; val: string; children: Xml[]; text: string };
const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);
function documentXml(bytes: Buffer): DocBlock[] {
  const root: Xml = { name: "", val: "", children: [], text: "" };
  const stack = [root];
  let count = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw Error("DOCTYPE forbidden");
  });
  parser.on("error", () => {
    throw Error("Invalid XML");
  });
  parser.on("opentag", (tag) => {
    if (++count > 20000 || stack.length > 64) throw Error("XML limit");
    const node: Xml = {
      name: wordNamespaces.has(tag.uri) ? tag.local : "",
      val:
        Object.values(tag.attributes).find(
          (a) => a.local === "val" && wordNamespaces.has(a.uri),
        )?.value || "",
      children: [],
      text: "",
    };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  const text = (value: string) => {
    stack.at(-1)!.text += value;
  };
  parser.on("text", text);
  parser.on("cdata", text);
  parser
    .write(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    )
    .close();
  const doc = root.children.find((n) => n.name === "document");
  const body = doc?.children.find((n) => n.name === "body");
  if (!body) throw Error("Missing document body");
  const child = (n: Xml, name: string) =>
    n.children.find((c) => c.name === name);
  function paragraph(n: Xml): DocParagraph {
    const runs: DocRun[] = [];
    const props = child(n, "pPr");
    const style = props && child(props, "pStyle")?.val;
    const heading = /^(?:heading|titre)([1-6])$/i.exec(style || "");
    function walk(current: Xml) {
      if (["del", "pPr", "rPr", "instrText"].includes(current.name)) return;
      if (current.name === "r") {
        const rPr = child(current, "rPr");
        const enabled = (key: string) => {
          const prop = rPr && child(rPr, key);
          return !!prop && !["0", "false", "off"].includes(prop.val);
        };
        let value = "";
        function inline(c: Xml) {
          if (c.name === "t") value += c.text;
          else if (c.name === "br" || c.name === "cr") value += "\n";
          else if (c.name === "tab") value += "\t";
          else if (c.name === "drawing" || c.name === "pict")
            value += "[Illustration — voir l’original]";
          else if (c.name !== "rPr" && c.name !== "instrText")
            c.children.forEach(inline);
        }
        current.children.forEach(inline);
        if (value)
          runs.push({ text: value, bold: enabled("b"), italic: enabled("i") });
      } else current.children.forEach(walk);
    }
    walk(n);
    return {
      kind: "paragraph",
      runs,
      ...(heading ? { heading: Number(heading[1]) } : {}),
      ...(props && child(props, "numPr") ? { list: true } : {}),
    };
  }
  const blocks: DocBlock[] = [];
  function block(n: Xml) {
    if (n.name === "p") blocks.push(paragraph(n));
    else if (n.name === "tbl") {
      const rows = n.children
        .filter((c) => c.name === "tr")
        .map((row) =>
          row.children
            .filter((c) => c.name === "tc")
            .map((cell) => {
              const paragraphs: DocParagraph[] = [];
              function collect(c: Xml) {
                if (c.name === "p") paragraphs.push(paragraph(c));
                else c.children.forEach(collect);
              }
              cell.children.forEach(collect);
              return paragraphs;
            }),
        );
      if (rows.length > 500 || rows.some((r) => r.length > 64))
        throw Error("Table limit");
      blocks.push({ kind: "table", rows });
    } else if (n.name !== "del" && n.name !== "sectPr")
      n.children.forEach(block);
  }
  body.children.forEach(block);
  return blocks;
}

export async function docxPreview(bytes: Buffer): Promise<FilePreview> {
  try {
    const { content } = await inspectCorpusZip(
      {
        blobs: {
          async get(_key, range) {
            const data = range
              ? bytes.subarray(range.offset, range.offset + range.length)
              : bytes;
            return {
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(data);
                  controller.close();
                },
              }),
              size: data.length,
            };
          },
        },
      },
      { bytes: bytes.length, sha256: "docx-preview" },
      "word/document.xml",
      DOCX_XML_BYTES,
    );
    if (!content) throw Error("Missing DOCX content");
    return { kind: "docx", blocks: documentXml(content) };
  } catch {
    return {
      kind: "unavailable",
      reason:
        "L’aperçu de ce DOCX est indisponible : document invalide, chiffré ou trop complexe. Téléchargez l’original pour le consulter.",
    };
  }
}
