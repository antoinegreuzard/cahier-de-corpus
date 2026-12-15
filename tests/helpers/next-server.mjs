import { spawn } from "node:child_process";
export async function nextServer(t, port, backend, origin = "") {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/TOKEN|SECRET|PASSWORD|^VERCEL_|^CLOUDFLARE_/.test(key),
    ),
  );
  const child = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      env: {
        ...env,
        CAHIER_BACKEND_URL: backend,
        CAHIER_LOCAL_BACKEND: "true",
        PUBLIC_APP_ORIGIN: origin,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (data) => (output += data.toString()));
  let errors = "";
  child.stderr.on("data", (data) => (errors += data.toString()));
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null)
      throw new Error(`Next test server stopped: ${errors}`);
    // Next reports the actual bound port when --port 0 is used. Do not probe
    // an application route: the fixture backend may still be starting.
    const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin && output.includes("Ready in")) return origin;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Next test server unavailable");
}
