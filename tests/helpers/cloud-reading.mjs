import { DEMO_CORPUS_FOLDER_ID } from "../../shared/corpus.ts";
import { sha, zipEntries } from "./library-bundle.mjs";
import { createCloud } from "./cloud.mjs";
export async function cloudReading(sample, options = {}) {
  let files = sample.map((f, i) => ({
    libraryId: `libfile_sample${i}`,
    path: f.path,
    transportId: `file_sample${i}`,
    revision: "1",
    bytes: Buffer.byteLength(f.body),
    modifiedAt: "2026-10-25T10:00:00.000Z",
    mime: null,
  }));
  let manifest = {
    schema_version: 3,
    folder: { id: DEMO_CORPUS_FOLDER_ID, path: "/Corpus" },
    complete: true,
    files,
  };
  let pack;
  const cloud = createCloud({
    ...options,
    probe: true,
    outboundService: async (request) =>
      request.url.endsWith("/manifest")
        ? Response.json(manifest)
        : new Response(pack),
  });
  const ns = await cloud.mf.getDurableObjectNamespace("ARCHIVE"),
    stub = ns.get(ns.idFromName("cahier-de-corpus"));
  const request = async (path, body) => {
    const r = await cloud.mf.dispatchFetch("http://localhost" + path, {
      headers: {
        authorization: `Bearer ${cloud.admin}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) throw Error(`HTTP ${r.status}: ${await r.text()}`);
    return r.json();
  };
  async function publish(change = false) {
    if (change) {
      sample = [
        { ...sample[0], body: sample[0].body + "\nchangementuniquesingulier" },
        ...sample.slice(1),
      ];
      files = [
        {
          ...files[0],
          revision: "2",
          transportId: "file_changed",
          bytes: Buffer.byteLength(sample[0].body),
          modifiedAt: "2026-10-25T11:00:00.000Z",
        },
        ...files.slice(1),
      ];
      manifest = { ...manifest, files };
    }
    pack = zipEntries([
      [
        "manifest.json",
        Buffer.from(
          JSON.stringify({
            files: files.map((f, i) => ({
              libraryId: f.libraryId,
              metadataAfter: f,
              sha256: sha(Buffer.from(sample[i].body)),
            })),
          }),
        ).toString("base64"),
      ],
      ...sample.map((f, i) => [
        `files/${files[i].libraryId}`,
        Buffer.from(f.body).toString("base64"),
      ]),
    ]);
    const begin = await stub.corpusOperation("begin", {
      url: "https://files.example.test/manifest",
    });
    if (begin.error) throw Error(begin.error);
    const runId = begin.run.id;
    const sent = await stub.corpusOperation("pack", {
      runId,
      url: "https://files.example.test/pack",
    });
    if (sent.error) throw Error(sent.error);
    const receipt = await stub.corpusOperation("commit", {
      runId,
      url: "https://files.example.test/manifest",
    });
    if (receipt.error) throw Error(receipt.error);
    await request("/api/admin/publish", { corpusRunId: runId });
    return runId;
  }
  return { ...cloud, stub, request, publish };
}
