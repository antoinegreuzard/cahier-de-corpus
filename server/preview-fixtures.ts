import { crc32 } from "node:zlib";
import type { Store } from "./archive.ts";
import type { Corpus } from "./corpus.ts";
import { sha } from "./corpus.ts";
import type { WritableCorpusBlobs } from "./corpus-storage.ts";
import {
  DEMO_CORPUS_FOLDER_ID,
  DEMO_CORPUS_FOLDER_PATH,
} from "../shared/corpus.ts";

function zip(name: string, data: Buffer) {
  const path = Buffer.from(name),
    crc = crc32(data),
    local = Buffer.alloc(30),
    directory = Buffer.alloc(46),
    end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(path.length, 26);
  directory.writeUInt32LE(0x02014b50);
  directory.writeUInt16LE(20, 4);
  directory.writeUInt16LE(20, 6);
  directory.writeUInt32LE(crc, 16);
  directory.writeUInt32LE(data.length, 20);
  directory.writeUInt32LE(data.length, 24);
  directory.writeUInt16LE(path.length, 28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + path.length, 12);
  end.writeUInt32LE(local.length + path.length + data.length, 16);
  return Buffer.concat([local, path, data, directory, path, end]);
}
function largePdf() {
  const parts = ["%PDF-1.4\n% Document de démonstration\n"],
    offsets = [0];
  const content = "BT /F1 14 Tf 30 80 Td (Exemple de corpus) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(parts.join("")));
    parts.push(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }
  // Valid PDF comments before xref exercise a download above Vercel's 4.5 MB limit.
  parts.push(("%" + "x".repeat(1022) + "\n").repeat(5120));
  const xref = Buffer.byteLength(parts.join(""));
  parts.push(
    `xref\n0 6\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join(
        "",
      )}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
  return Buffer.from(parts.join(""));
}
/** Deterministic synthetic originals shared by previews and local development. */
export function previewFiles(): [string, Buffer][] {
  return [
    [
      "Bienvenue.md",
      Buffer.from(
        "# Carnet de démonstration\n\nDonnées fictives réservées aux essais.\n\n## Documents\n[Atlas](Sources/atlas.html) · [PDF](Sources/exemple.pdf) · [Archive](Sources/protocole.zip)\n",
      ),
    ],
    [
      "Sources/image.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+afoQAAAAASUVORK5CYII=",
        "base64",
      ),
    ],
    [
      "Sources/atlas.html",
      Buffer.from(
        '<!doctype html><html lang="fr"><meta charset="utf-8"><title>Atlas fictif</title><style>body{font-family:system-ui;background:#f7f6f1;color:#30362c;padding:2rem}</style><h1>Atlas de démonstration</h1><img src="image.png" alt="Exemple"><p><a href="../Bienvenue.md">Retour au carnet</a></p></html>',
      ),
    ],
    ["Sources/exemple.pdf", largePdf()],
    [
      "Sources/protocole.zip",
      zip(
        "protocole.md",
        Buffer.from(
          "# Protocole fictif\n\nExemple de lecture dans une archive.\n",
        ),
      ),
    ],
    [
      "Formats/mesures.csv",
      Buffer.from(
        'Lettre;Correspondances;Observation\nAlpha;12;"Deux signes proches"\nBêta;7;"À comparer"\n',
      ),
    ],
    [
      "Formats/comparaison.py",
      Buffer.from(
        "# Exemple fictif, affiché sans exécution\ndef comparer(a, b):\n    return a == b\n",
      ),
    ],
    [
      "Formats/resultats.json",
      Buffer.from(
        '{"experience":"fictive","comparaisons":[{"lettre":"Alpha","score":0.75}]}',
      ),
    ],
    [
      "Formats/rapport.docx",
      zip(
        "word/document.xml",
        Buffer.from(
          '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Rapport fictif</w:t></w:r></w:p><w:p><w:r><w:t>Ce document permet de tester la lecture Word.</w:t></w:r></w:p></w:body></w:document>',
        ),
      ),
    ],
  ];
}
export async function seedPreview(
  store: Store,
  corpus: Corpus,
  blobs: WritableCorpusBlobs,
) {
  if (store.getSetting("previewSeeded")) return;
  const sample = previewFiles();
  const files = sample.map(([path, body], i) => ({
    libraryId: `libfile_preview${i}`,
    transportId: `file_preview_${i}`,
    path,
    bytes: body.length,
    revision: "1",
    modifiedAt: "2026-10-26T00:00:00Z",
    mime: null,
  }));
  const manifest = {
    schema_version: 3 as const,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: DEMO_CORPUS_FOLDER_PATH },
    complete: true as const,
    files,
  };
  const run = corpus.begin(manifest).run!.id;
  for (let i = 0; i < files.length; i++) {
    const body = sample[i][1],
      hash = sha(body);
    await blobs.put(
      `sha256/${hash}`,
      new Response(new Uint8Array(body)).body!,
      body.length,
    );
    corpus.received(run, files[i].libraryId, files[i], hash);
  }
  corpus.commit(run, manifest);
  corpus.publishNow(run);
  store.setSetting("previewSeeded", "1");
}
