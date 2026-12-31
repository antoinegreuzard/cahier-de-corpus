import { createHash } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import { sourceKey, sourceUrl } from "../../scripts/library-sync/scope.ts";
import {
  DEMO_CORPUS_FOLDER_ID,
  DEMO_CORPUS_FOLDER_PATH,
} from "../../shared/corpus.ts";

export const SCOPE = [
  {
    libraryId: "libfile_sample_sources",
    filename: "sources-fictives.md",
    category: "sources",
  },
  {
    libraryId: "libfile_sample_research",
    filename: "travaux-fictifs.md",
    category: "travaux",
  },
  {
    libraryId: "libfile_sample_journal",
    filename: "veille-fictive.md",
    category: "veille",
  },
  {
    libraryId: "libfile_sample_plan",
    filename: "plan-fictif.md",
    category: "plan",
  },
];

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function fixture(
  revision = "2",
  content = (i) =>
    Buffer.from(
      `Original ${i}: version ${i === 2 ? 1 : revision}\nÉcriture intégrale.\r\n`,
    ),
) {
  const bytes = SCOPE.map((_, i) => content(i));
  const records = SCOPE.map((s, i) => ({
    sourceKey: sourceKey(s.libraryId),
    filename: s.filename,
    sourceUrl: sourceUrl(s.libraryId),
    category: s.category,
    dataBase64: bytes[i].toString("base64"),
  }));
  const manifest = {
    schema_version: 2,
    folder: {
      id: DEMO_CORPUS_FOLDER_ID,
      name: DEMO_CORPUS_FOLDER_PATH.slice(1),
      path: DEMO_CORPUS_FOLDER_PATH,
    },
    files: SCOPE.map((s, i) => {
      const metadata = {
        name: s.filename,
        path: `${DEMO_CORPUS_FOLDER_PATH}/${s.filename}`,
        library_file_id: s.libraryId,
        file_id: `file_transport_${i}`,
        version_id: revision,
        size_bytes: bytes[i].length,
        modified_at: "2026-10-24T15:00:00Z",
        mime_type: "text/markdown",
      };
      return {
        expected_name: s.filename,
        expected_library_file_id: s.libraryId,
        metadata_before: metadata,
        metadata_after: { ...metadata },
        received_library_file_id: s.libraryId,
        received_version: revision,
        archive_member: `originaux/${s.filename}`,
        size_bytes_calculated: bytes[i].length,
        sha256: sha(bytes[i]),
      };
    }),
  };
  const entries = SCOPE.map((s, i) => [
    `originaux/${s.filename}`,
    bytes[i].toString("base64"),
  ]);
  return {
    bytes,
    records,
    manifest,
    entries,
    zip: () =>
      zipEntries([
        [
          "manifest.json",
          Buffer.from(JSON.stringify(manifest)).toString("base64"),
        ],
        ...entries,
      ]),
  };
}
export function zipEntries(entries, { compress = false } = {}) {
  const files = [],
    directory = [];
  let offset = 0;
  for (const [name, encoded] of entries) {
    const path = Buffer.from(name),
      data = Buffer.from(encoded, "base64"),
      crc = crc32(data);
    const body = compress ? deflateRawSync(data) : data;
    const method = compress ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    // Readers decode names as CP437 without the UTF-8 flag.
    const flags = path.length === name.length ? 0 : 0x0800;
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, path, body);
    directory.push(central, path);
    offset += local.length + path.length + body.length;
  }
  const end = Buffer.alloc(22),
    central = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}
