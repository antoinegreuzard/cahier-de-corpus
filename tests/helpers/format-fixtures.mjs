import { zipEntries } from "./library-bundle.mjs";
export const wordXml = (body) =>
  `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
export const docx = (xml) =>
  zipEntries([["word/document.xml", Buffer.from(xml).toString("base64")]]);
export const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
export const sampleWord = docx(
  wordXml(`
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Rapport de comparaison</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Texte accentué</w:t><w:tab/><w:br/><w:cr/><w:t><![CDATA[Suite <script>]]></w:t><w:drawing/></w:r>
    <w:hyperlink><w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/></w:rPr><w:t>Lien visible sans requête externe</w:t><w:instrText>INSTRUCTION</w:instrText></w:r></w:hyperlink>
    <w:del>${paragraph("SUPPRIMÉ")}</w:del><w:instrText>CHAMP</w:instrText><w:r><w:rPr/></w:r>
  </w:p>
  <w:tbl><w:tblPr/><w:tr><w:trPr/><w:tc>${paragraph("Mesure")}</w:tc><w:tc>${paragraph("Valeur")}</w:tc></w:tr>
    <w:tr><w:tc><w:sdt>${paragraph("Alpha")}</w:sdt></w:tc><w:tc>${paragraph("42")}</w:tc></w:tr></w:tbl>
  <w:sdt>${paragraph("Dernier paragraphe")}</w:sdt><w:sectPr/><w:del>${paragraph("ANCIEN")}</w:del>`),
);
export function formatSamples() {
  const csv =
    '\ufeffNom;Valeur;Note\r\nAlpha;10;"Deux lignes\navec un ; et ""guillemets"""\r\nBêta;2;=1+1\r\n';
  return [
    { path: "Formats/mesures.csv", body: csv },
    {
      path: "Formats/script.py",
      body: '# comparaison\ndef comparer(a, b):\n    return "<img src=x onerror=alert(1)>"\n',
    },
    ...["cpp", "hpp", "cjs", "sh", "lex", "sha256", "txt", "json", "jsonl"].map(
      (ext) => ({
        path: `Formats/source.${ext}`,
        body: ext.startsWith("json")
          ? '{"nombre":9007199254740993,"titre":"Comparaison"}'
          : "Échantillon de texte",
      }),
    ),
    { path: "Formats/README", body: "Fichier sans extension — lisible" },
    { path: "Formats/empty.txt", body: "" },
    { path: "Formats/raw.bin", body: Buffer.from([0, 1, 2]) },
    { path: "Formats/model.pt", body: Buffer.from([0, 1, 2]) },
    { path: "Formats/ocr.traineddata", body: Buffer.from([0, 1, 2]) },
    { path: "Formats/rapport.docx", body: sampleWord },
    { path: "Formats/invalid.docx", body: Buffer.from("not a docx") },
    {
      path: "Formats/pieces.zip",
      body: zipEntries([
        ["rapport.docx", sampleWord.toString("base64")],
        ["mesures.csv", Buffer.from(csv).toString("base64")],
        ["source.py", Buffer.from("print('archive')").toString("base64")],
      ]),
    },
  ];
}
