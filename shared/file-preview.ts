import { fileFormat, NO_EXTENSION } from "./search.ts";

export const TEXT_PREVIEW_BYTES = 1024 * 1024;
export const DOCX_PREVIEW_BYTES = 8 * 1024 * 1024;
export const DOCX_XML_BYTES = 2 * 1024 * 1024;
export function textExcerpt(body: string) {
  const bytes = new TextEncoder().encode(body);
  const truncated = bytes.length > TEXT_PREVIEW_BYTES;
  return {
    body: new TextDecoder().decode(bytes.subarray(0, TEXT_PREVIEW_BYTES), {
      stream: truncated,
    }),
    truncated,
  };
}
export const textFormats = new Set([
  "txt",
  "csv",
  "json",
  "jsonl",
  "py",
  "sh",
  "cpp",
  "hpp",
  "cjs",
  "js",
  "css",
  "lex",
  "sha256",
  NO_EXTENSION,
]);
export function previewKind(path: string) {
  const format = fileFormat(path);
  return format === "docx"
    ? "docx"
    : textFormats.has(format)
      ? "text"
      : "binary";
}
export type TextPreview = {
  kind: "text";
  body: string;
  truncated: boolean;
  encoding: string;
};
export type DocRun = { text: string; bold?: boolean; italic?: boolean };
export type DocParagraph = {
  kind: "paragraph";
  runs: DocRun[];
  heading?: number;
  list?: boolean;
};
export type DocBlock =
  DocParagraph | { kind: "table"; rows: DocParagraph[][][] };
export type FilePreview =
  | TextPreview
  | { kind: "docx"; blocks: DocBlock[] }
  | {
      kind: "unavailable";
      reason: string;
    };
export function binaryDescription(path: string) {
  switch (fileFormat(path)) {
    case "pt":
      return "Modèle ou tenseurs PyTorch. Ce fichier nécessite un outil spécialisé pour être inspecté.";
    case "traineddata":
      return "Données de reconnaissance de caractères Tesseract. Elles ne contiennent pas de document directement lisible.";
    case "bin":
      return "Données binaires. Leur interprétation dépend du logiciel qui les a produites.";
    case "doc":
      return "Ancien document Word (.doc). Téléchargez l’original pour l’ouvrir dans Word ou LibreOffice.";
    default:
      return "Ce format ne dispose pas d’un aperçu lisible dans le navigateur.";
  }
}
