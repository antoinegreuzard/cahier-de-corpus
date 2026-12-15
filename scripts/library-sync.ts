import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBackend } from "./library-sync/backend.ts";
import { synchronize, nextSyncAt } from "./library-sync/core.ts";
import type { LibrarySource } from "./library-sync/core.ts";
import {
  folderUrl,
  parseLibraryScope,
  SyncError,
} from "./library-sync/scope.ts";

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0];
  if (!["--inspect", "--dry-run", "--apply"].includes(mode))
    throw new SyncError(
      "USAGE: --inspect | --dry-run|--apply --adapter MODULE --registry PERSISTENT_JSON",
    );
  const options = new Map<string, string>();
  for (let i = 1; i < args.length; i += 2) {
    if (
      !["--adapter", "--registry"].includes(args[i]) ||
      !args[i + 1] ||
      options.has(args[i])
    )
      throw new SyncError("INVALID_ARGUMENTS");
    options.set(args[i], args[i + 1]);
  }
  // The Work connector is separate; this legacy CLI still needs an adapter.
  if (mode !== "--inspect" && !options.has("--adapter"))
    throw new SyncError("LIBRARY_ADAPTER_MISSING");
  if (mode !== "--inspect" && !options.has("--registry"))
    throw new SyncError("PERSISTENT_REGISTRY_REQUIRED");
  const token = process.env.CAHIER_ADMIN_TOKEN;
  if (!token) throw new SyncError("ADMIN_TOKEN_ENV_REQUIRED");
  const folderId = process.env.CAHIER_CORPUS_FOLDER_ID;
  if (!folderId || !/^[a-f0-9]{32}$/.test(folderId))
    throw new SyncError("LIBRARY_FOLDER_ENV_REQUIRED");
  const scope = parseLibraryScope(process.env.CAHIER_LIBRARY_SCOPE ?? "");
  const backend = createBackend({
    adminToken: token,
    cloudflareToken: process.env.CLOUDFLARE_API_TOKEN || "",
    backendUrl: process.env.CAHIER_BACKEND_URL || "",
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || "",
    namespaceId: process.env.CAHIER_LIBRARY_NAMESPACE_ID || "",
    objectId: process.env.CAHIER_LIBRARY_OBJECT_ID || "",
    scope,
  });
  if (mode === "--inspect") {
    console.log(
      JSON.stringify(
        {
          state: await backend.inspect(),
          overview: await backend.overview(),
          nextSyncProposal: nextSyncAt(new Date()),
          scheduled: false,
        },
        null,
        2,
      ),
    );
    return;
  }
  const module = await import(
    pathToFileURL(resolve(options.get("--adapter")!)).href
  );
  const source = module.default as LibrarySource;
  if (!source || typeof source.readCurrent !== "function")
    throw new SyncError("INVALID_LIBRARY_ADAPTER");
  const result = await synchronize({
    source,
    backend,
    folderUrl: folderUrl(folderId),
    folderPath: process.env.CAHIER_CORPUS_FOLDER_PATH?.trim() || undefined,
    scope,
    registryPath: options.get("--registry")!,
    apply: mode === "--apply",
  });
  // A scheduler can route stdout only on change; errors use stderr + exit 1.
  if (result.notify || mode === "--dry-run")
    console.log(JSON.stringify(result));
}
try {
  await main();
} catch (error) {
  console.error(
    JSON.stringify({
      error:
        error instanceof SyncError
          ? error.code
          : "SYNC_FAILED_INTERVENTION_REQUIRED",
      interventionRequired: true,
    }),
  );
  process.exitCode = 1;
}
