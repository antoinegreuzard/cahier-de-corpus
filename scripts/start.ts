import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { configuredBackendOrigin } from "../shared/backend.ts";
import { availableLoopbackPort, createLocalRelay } from "./local-relay.ts";
const production = process.argv.includes("--production");
const corpus = process.argv.includes("--corpus");
if (corpus && production)
  throw new Error(
    "Le corpus fictif utilise uniquement le serveur de développement.",
  );
const local = corpus ? await import("./dev-corpus.ts") : undefined;
const settings = local?.localCorpusSettings(process.env);
const cloud =
  process.env.E2E_BACKEND === "cloud" || process.argv.includes("--cloud");
const port = settings?.port ?? Number(process.env.PORT || 3000);
const apiPort = settings?.apiPort ?? Number(process.env.API_PORT || port + 1);
// Browsers leave out a default port: http://127.0.0.1:80 is http://127.0.0.1.
function browserOrigin(value: string | undefined) {
  const url = value ? URL.parse(value) : null;
  return url && url.href === `${url.origin}/` ? url.origin : value;
}
const origin =
  settings?.origin ||
  browserOrigin(process.env.PUBLIC_APP_ORIGIN) ||
  `http://127.0.0.1:${port}`;
const externalBackend = process.env.CAHIER_BACKEND_URL;
const relaySecret = externalBackend
  ? undefined
  : randomBytes(32).toString("hex");
const backend =
  settings?.backend ??
  configuredBackendOrigin({
    ...process.env,
    API_PORT: String(apiPort),
    CAHIER_LOCAL_BACKEND: "true",
  });
let relay: import("node:http").Server | undefined;
let frontendRelay: import("node:http").Server | undefined;
let localCloud:
  ReturnType<NonNullable<typeof local>["createLocalCorpus"]> | undefined;
const children: ReturnType<typeof spawn>[] = [];
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  relay?.close();
  frontendRelay?.close();
  for (const child of children) child.kill("SIGTERM");
  await Promise.allSettled([
    ...(localCloud ? [localCloud.mf.dispose()] : []),
    ...children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("exit", () => resolve());
        }),
    ),
  ]);
  process.exit(code);
}
function run(args: string[], env: NodeJS.ProcessEnv, service = true) {
  const child = spawn(process.execPath, args, { stdio: "inherit", env });
  children.push(child);
  child.once("exit", (code) => {
    if (service && !stopping) void stop(code || 1);
  });
  child.once("error", () => void stop(1));
  return child;
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => void stop());

async function waitForOk(url: string, attempts: number) {
  for (let attempt = 0; attempt < attempts && !stopping; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      if (response.ok) return !stopping;
    } catch {
      /* starting */
    }
    if (!stopping) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function main() {
  if (!corpus && process.env.E2E_DATA_DIR) {
    const { browserRelay } = await import("../tests/helpers/browser-relay.ts");
    relay = await browserRelay(apiPort, apiPort + 1);
  }
  if (settings && local) {
    if (local.localCorpusNeedsBuild()) {
      console.log("Compilation locale du Worker (sans déploiement).");
      const build = run(
        ["scripts/cloud-bundle.ts"],
        {
          ...local.localCorpusEnvironment(process.env),
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_LOG_PATH: `${settings.directory}/logs`,
          XDG_CONFIG_HOME: `${settings.directory}/config`,
        },
        false,
      );
      const code = await new Promise<number | null>((resolve) => {
        build.once("exit", resolve);
        build.once("error", () => resolve(1));
      });
      if (code !== 0 || stopping) return stop(1);
    }
    localCloud = local.createLocalCorpus(settings);
    const seeded = await localCloud.ready;
    if (stopping) return;
    console.log(
      seeded.seeded
        ? "Corpus fictif importé et publié localement."
        : "Corpus local existant conservé.",
    );
  } else if (!externalBackend)
    // Local API only. Keys remain in this process; never passed to the Next child.
    run(cloud ? ["scripts/cloud-test-server.ts"] : ["server/index.ts"], {
      ...process.env,
      PORT: String(relay ? apiPort + 1 : apiPort),
      HOST: "127.0.0.1",
      PUBLIC_APP_ORIGIN: origin,
      ...(relaySecret ? { CAHIER_RELAY_SECRET: relaySecret } : {}),
    });
  if (!(await waitForOk(`${backend}/api/health`, 100))) return stop(1);
  else {
    const env = Object.fromEntries(
      Object.entries(
        local ? local.localCorpusEnvironment(process.env) : process.env,
      ).filter(
        ([key]) =>
          !/TOKEN|SECRET|PASSWORD|^E2E_|^CLOUDFLARE_|^VERCEL_|^CORPUS_(?:SOURCE|GOOGLE_|ONEDRIVE_|S3_)|^CAHIER_DATABASE_|^AWS_/.test(
            key,
          ),
      ),
    );
    const publicHost = corpus ? "127.0.0.1" : process.env.HOST || "127.0.0.1";
    const frontendPort = relaySecret ? await availableLoopbackPort() : port;
    run(
      [
        "node_modules/next/dist/bin/next",
        production ? "start" : "dev",
        "--hostname",
        relaySecret ? "127.0.0.1" : publicHost,
        "--port",
        String(frontendPort),
        ...(!production ? ["--webpack"] : []),
      ],
      {
        ...env,
        ...(corpus
          ? { NODE_ENV: "development", PUBLIC_APP_ORIGIN: origin }
          : {}),
        VERCEL_ENV: corpus ? "" : process.env.VERCEL_ENV || "", // Non-secret environment name only.
        PUBLIC_APP_ORIGIN: origin,
        CAHIER_BACKEND_URL: backend,
        CAHIER_LOCAL_BACKEND: backend.startsWith("http:") ? "true" : "false",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    );
    if (relaySecret) {
      const frontend = `http://127.0.0.1:${frontendPort}`;
      // The public API health route bypasses Next, so probe Next before listening.
      if (!(await waitForOk(`${frontend}/favicon.svg`, 120))) return stop(1);
      frontendRelay = createLocalRelay({
        frontend,
        backend,
        secret: relaySecret,
        trustedProxy: process.env.CAHIER_TRUSTED_PROXY === "true",
      });
      await new Promise<void>((resolve, reject) => {
        frontendRelay!.once("error", reject);
        frontendRelay!.listen(port, publicHost, resolve);
      });
    }
    if (settings) {
      if (!(await waitForOk(origin, 120))) return stop(1);
      console.log(`Corpus de développement prêt : ${origin}/corpus`);
      console.log(
        `Accès locaux dans ${settings.keysPath} (champs reader et admin). Arrêt : Ctrl+C.`,
      );
    }
  }
}
try {
  await main();
} catch (error) {
  if (!stopping) {
    console.error(
      error instanceof Error ? error.message : "Démarrage local impossible.",
    );
    await stop(1);
  }
}
