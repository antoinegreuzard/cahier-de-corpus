import test from "node:test";
import assert from "node:assert/strict";
import { cloudReading } from "../helpers/cloud-reading.mjs";
import { formatSamples } from "../helpers/format-fixtures.mjs";
import { corpusFileUrl } from "../../shared/page-paths.ts";
test("Worker serves private DOCX, CSV and source previews including ZIP members without altering originals", async (t) => {
  const samples = formatSamples();
  const { mf, reader, publish } = await cloudReading(samples);
  t.after(() => mf.dispose());
  const snapshot = await publish();
  const session = await mf.dispatchFetch("http://localhost/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: reader }),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie").split(";")[0];
  const get = (path, member = "", mode = "preview", auth = true) =>
    mf.dispatchFetch(
      "http://localhost" + corpusFileUrl(path, snapshot, mode, member),
      { headers: auth ? { cookie } : {} },
    );
  for (const path of [
    "Formats/rapport.docx",
    "Formats/mesures.csv",
    "Formats/script.py",
  ])
    assert.equal((await get(path, "", "preview", false)).status, 401);
  for (const sample of samples.filter(
    (s) => !/\.(zip|bin|pt|traineddata|docx)$/.test(s.path),
  )) {
    const r = await get(sample.path);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control"), /no-store/);
    assert.equal((await r.json()).body, sample.body.replace(/^\ufeff/, ""));
  }
  for (const [path, member] of [
    ["Formats/rapport.docx", ""],
    ["Formats/pieces.zip", "rapport.docx"],
  ]) {
    const result = await (await get(path, member)).json();
    assert.equal(result.kind, "docx");
    assert.equal(result.blocks[2].rows[1][1][0].runs[0].text, "42");
  }
  assert.equal(
    (await (await get("Formats/invalid.docx")).json()).kind,
    "unavailable",
  );
  assert.equal(
    (await (await get("Formats/pieces.zip", "mesures.csv")).json()).kind,
    "text",
  );
  assert.equal((await get("Formats/model.pt")).status, 415);
  assert.deepEqual(
    Buffer.from(
      await (await get("Formats/rapport.docx", "", "download")).arrayBuffer(),
    ),
    samples.find((s) => s.path.endsWith("rapport.docx")).body,
  );
});
