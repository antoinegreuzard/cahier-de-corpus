import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { directorySource } from "../server/corpus-sources/directory.ts";
import { openLocalSqlite } from "../server/portable-db/sqlite.ts";
import {
  privateFileBlobs,
  startPortableNode,
} from "../server/portable/node.ts";
import { createPortableRuntime } from "../server/portable/runtime.ts";
import { previewFiles } from "../server/preview-fixtures.ts";

const port = Number(process.env.PORT || 3000);
const apiPort = Number(process.env.API_PORT || 3001);
if (
  [port, apiPort].some(
    (value) => !Number.isInteger(value) || value < 1 || value > 65535,
  ) ||
  port === apiPort
)
  throw new Error(
    "PORT et API_PORT doivent désigner deux ports valides distincts.",
  );

const origin =
  process.env.CAHIER_DEMO_ORIGIN ||
  process.env.RENDER_EXTERNAL_URL ||
  `http://127.0.0.1:${port}`;
const url = URL.parse(origin);
if (
  !url ||
  url.origin !== origin ||
  (url.protocol !== "https:" &&
    (url.protocol !== "http:" || url.hostname !== "127.0.0.1"))
)
  throw new Error(
    "L’origine de la démo doit être une origine HTTPS ou locale.",
  );

const adminToken = randomBytes(32).toString("hex");
const readerToken = randomBytes(32).toString("hex");

async function seed(sourceDir: string, dataDir: string) {
  const files = previewFiles();
  await mkdir(dataDir, { mode: 0o700 });
  for (const [path, content] of files) {
    const file = join(sourceDir, path);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, content, { mode: 0o600, flag: "wx" });
  }
  const db = openLocalSqlite(join(dataDir, "cahier.sqlite"));
  try {
    const runtime = await createPortableRuntime({
      db,
      source: directorySource(sourceDir, dataDir),
      blobs: privateFileBlobs(join(dataDir, "originaux")),
      publicOrigin: origin,
      adminToken,
      readerToken,
    });
    async function adminRequest(
      path: string,
      method: "GET" | "POST",
      body?: unknown,
    ) {
      const headers = new Headers({
        authorization: `Bearer ${adminToken}`,
        origin,
      });
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await runtime.fetch(
        new Request(new URL(path, origin), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      if (!response.ok)
        throw new Error(
          `Préparation de la démo refusée pour ${path} (HTTP ${response.status}).`,
        );
      return response.json();
    }

    await adminRequest("/api/admin/corpus-sync", "POST");
    for (let attempt = 0; await runtime.tick(); attempt++) {
      if (attempt === 99)
        throw new Error("L’import du corpus fictif n’est pas terminé.");
    }
    const { corpusPending } = (await adminRequest(
      "/api/admin/status",
      "GET",
    )) as { corpusPending: { runId: string } | null };
    if (corpusPending)
      await adminRequest("/api/admin/publish", "POST", {
        corpusRunId: corpusPending.runId,
      });
    const catalog = (await adminRequest("/api/corpus", "GET")) as {
      corpusTotal: number;
      snapshot: string | null;
    };
    if (!catalog.snapshot || catalog.corpusTotal !== files.length)
      throw new Error("Le corpus fictif publié est incomplet.");
    console.log(`Corpus de démonstration publié (${files.length} fichiers).`);
  } finally {
    await db.close();
  }
}

const root = await mkdtemp(join(tmpdir(), "cahier-demo-"));
try {
  const sourceDir = join(root, "source");
  const dataDir = join(root, "data");
  await seed(sourceDir, dataDir);
  const backend = await startPortableNode({
    engine: "sqlite",
    dataDir,
    source: directorySource(sourceDir, dataDir),
    adminToken,
    readerToken,
    publicDemo: true,
    env: {
      HOST: "127.0.0.1",
      PORT: String(apiPort),
      PUBLIC_APP_ORIGIN: origin,
    },
  });
  try {
    const child = spawn(
      process.execPath,
      ["scripts/start.ts", "--production"],
      {
        stdio: "inherit",
        env: {
          NODE_ENV: "production",
          HOST: url.protocol === "https:" ? "0.0.0.0" : "127.0.0.1",
          PORT: String(port),
          API_PORT: String(apiPort),
          PUBLIC_APP_ORIGIN: origin,
          CAHIER_BACKEND_URL: `http://127.0.0.1:${apiPort}`,
          CAHIER_LOCAL_BACKEND: "true",
        },
      },
    );
    const stop = () => child.kill("SIGTERM");
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    try {
      process.exitCode = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve(code ?? 1));
      });
    } finally {
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    }
  } finally {
    await backend.stop();
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
