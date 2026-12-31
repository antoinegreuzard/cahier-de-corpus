import test from "node:test";
import assert from "node:assert/strict";
import { textPreview, docxPreview } from "../../server/file-preview.ts";
import {
  previewKind,
  textExcerpt,
  TEXT_PREVIEW_BYTES,
  binaryDescription,
  DOCX_XML_BYTES,
} from "../../shared/file-preview.ts";
import { prettyJson } from "../../shared/structured-text.ts";
import { corpusMime } from "../../server/corpus-reader.ts";
import {
  docx,
  wordXml,
  sampleWord,
  paragraph,
} from "../helpers/format-fixtures.mjs";
import { zipEntries } from "../helpers/library-bundle.mjs";

test("formats are selected by basename; binary formats never become executable previews", () => {
  for (const ext of [
    "csv",
    "txt",
    "py",
    "sh",
    "cpp",
    "hpp",
    "lex",
    "sha256",
    "cjs",
    "json",
    "jsonl",
  ]) {
    assert.equal(
      previewKind(`directory.with.dots/FILE.${ext.toUpperCase()}`),
      "text",
    );
    assert.notEqual(corpusMime(`sample.${ext}`), "application/octet-stream");
  }
  assert.equal(previewKind("dir.with.dots/README"), "text");
  assert.equal(corpusMime("dir.csv/README"), "application/octet-stream");
  assert.equal(previewKind("rapport.DOCX"), "docx");
  for (const ext of ["bin", "pt", "traineddata", "doc", "unknown"]) {
    assert.equal(previewKind(`x.${ext}`), "binary");
    assert.ok(binaryDescription(`x.${ext}`).length > 20);
  }
});
test("text decoding keeps accents and complete characters; binary and unsupported encodings fail visibly", () => {
  assert.deepEqual(textExcerpt("Écrit"), { body: "Écrit", truncated: false });
  const excerpt = textExcerpt("a".repeat(TEXT_PREVIEW_BYTES - 1) + "é");
  assert.equal(excerpt.truncated, true);
  assert.equal(excerpt.body.length, TEXT_PREVIEW_BYTES - 1);
  const text = "Écriture — comparaison";
  for (const data of [Buffer.from(text), Buffer.from("\ufeff" + text)])
    assert.equal(textPreview(data, false).body, text);
  const le = Buffer.from("\ufeff" + text, "utf16le");
  assert.equal(textPreview(le, false).body, text);
  assert.equal(textPreview(Buffer.from(le).swap16(), false).body, text);
  assert.equal(textPreview(Buffer.alloc(0), false).body, "");
  assert.equal(textPreview(Buffer.from([0xff]), false).kind, "unavailable");
  assert.equal(textPreview(Buffer.from([0, 1, 2]), false).kind, "unavailable");
  const cut = Buffer.from("aé").subarray(0, 2);
  assert.deepEqual(textPreview(cut, true), {
    kind: "text",
    body: "a",
    truncated: true,
    encoding: "UTF-8",
  });
  assert.equal(textPreview(cut, false).kind, "unavailable");
  // pdftotext separates pages with a form feed.
  assert.equal(textPreview(Buffer.from("un\fdeux"), false).body, "un\ndeux");
});
test("DOCX extracts semantic content and emphases without external links, instructions, markup or deleted revisions", async () => {
  const result = await docxPreview(sampleWord);
  assert.equal(result.kind, "docx");
  assert.equal(result.blocks[0].heading, 1);
  assert.equal(result.blocks[1].list, true);
  assert.equal(result.blocks[1].runs[0].bold, true);
  assert.equal(result.blocks[1].runs[0].italic, true);
  assert.equal(result.blocks[1].runs[1].bold, false);
  assert.match(
    result.blocks[1].runs[0].text,
    /Texte accentué\t\n\nSuite <script>/,
  );
  assert.match(result.blocks[1].runs[0].text, /Illustration/);
  assert.equal(result.blocks[2].rows[1][1][0].runs[0].text, "42");
  assert.doesNotMatch(
    JSON.stringify(result),
    /SUPPRIMÉ|INSTRUCTION|CHAMP|ANCIEN/,
  );
  assert.equal((await docxPreview(docx(wordXml("")))).blocks.length, 0);
  const strict = wordXml(paragraph("Strict")).replace(
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
  );
  assert.equal(
    (await docxPreview(docx(strict))).blocks[0].runs[0].text,
    "Strict",
  );
});
test("DOCX bounds XML, nesting, nodes and tables; refuses DTD, corrupt archives and malformed documents", async () => {
  const invalid = [
    Buffer.from("bad"),
    zipEntries([["other.xml", Buffer.from("empty").toString("base64")]]),
    docx("<w:bad>"),
    docx("<document/>"),
    docx(wordXml("<w:p>")),
    docx(
      '<!DOCTYPE test [<!ENTITY x SYSTEM "https://example.com/secret">]>' +
        wordXml(paragraph("&x;")),
    ),
    docx(wordXml("<w:sdt>".repeat(65) + "</w:sdt>".repeat(65))),
    docx(wordXml("<w:p/>".repeat(20001))),
    docx(wordXml(paragraph("a".repeat(DOCX_XML_BYTES)))),
    docx(wordXml("<w:tbl>" + "<w:tr/>".repeat(501) + "</w:tbl>")),
    docx(wordXml("<w:tbl><w:tr>" + "<w:tc/>".repeat(65) + "</w:tr></w:tbl>")),
  ];
  for (const bytes of invalid)
    assert.equal((await docxPreview(bytes)).kind, "unavailable");
  const corrupted = Buffer.from(sampleWord);
  corrupted[60] ^= 1;
  assert.equal((await docxPreview(corrupted)).kind, "unavailable");
});
test("JSON formatting preserves numeric precision and escapes, and bounds expansion", () => {
  const source =
    '{"n":9007199254740993,"small":1.00000000000000000001,"str":' +
    JSON.stringify('[a] " \\ \n') +
    ',"ok":true,"items":[null,{}]}';
  const pretty = prettyJson(source);
  assert.ok(pretty);
  assert.match(pretty, /9007199254740993/);
  assert.match(pretty, /1\.00000000000000000001/);
  assert.deepEqual(JSON.parse(pretty), JSON.parse(source));
  assert.equal(prettyJson("broken"), null);
  assert.equal(prettyJson("[".repeat(50000) + "0" + "]".repeat(50000)), null);
});
