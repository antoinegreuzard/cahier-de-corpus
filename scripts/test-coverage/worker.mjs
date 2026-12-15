import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { MCR } from "monocart-coverage-reports";
import { coverageDir } from "./scope.mjs";

export async function collectWorker(mf, workerName) {
  const url = await mf.getInspectorURL();
  assert.equal(url.hostname, "127.0.0.1");
  url.protocol = "http:";
  const response = await fetch(new URL("/json/list", url), {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  const entries = await response.json();
  const worker = entries.find(
    (entry) => entry.id === `core:user:${workerName}`,
  );
  assert.ok(worker, "Inspecteur du Worker de test absent.");
  const endpoint = new URL(worker.webSocketDebuggerUrl);
  assert.equal(endpoint.host, url.host);
  assert.equal(endpoint.protocol, "ws:");
  const client = await MCR.CDPClient({
    url: endpoint.href,
    ws: { followRedirects: false },
  });
  try {
    const contexts = [];
    client.session.on("Runtime.executionContextCreated", ({ context }) =>
      contexts.push(context.id),
    );
    await client.session.send("Runtime.enable");
    assert.ok(contexts.length > 0, "Contexte du Worker de test absent.");
    const dir = path.join(coverageDir, "worker-raw");
    await mkdir(dir, { recursive: true });
    for (const contextId of contexts) {
      const response = await client.session.send("Runtime.evaluate", {
        expression: "globalThis.__coverage__",
        contextId,
        returnByValue: true,
      });
      const data = response.result?.value;
      assert.ok(
        data && Object.keys(data).length > 0,
        "Couverture Worker absente.",
      );
      await writeFile(
        path.join(dir, `${randomUUID()}.json`),
        JSON.stringify(data),
      );
    }
  } finally {
    await client.close();
  }
}
