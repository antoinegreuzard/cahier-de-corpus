import { verifyDeployment } from "./smoke-check.ts";
import { protectedGet } from "./protected-smoke.ts";

const input = process.argv[2];
if (!input)
  throw new Error("Usage : npm run smoke -- https://site.example [--vercel]");
const origin = new URL(input);
if (origin.protocol !== "https:" || origin.origin !== input)
  throw new Error("Une origine HTTPS exacte est requise.");
const protectedDeployment = process.argv.includes("--vercel");
const protectedRequest = protectedDeployment
  ? await protectedGet({
      origin: origin.origin,
      projectId: process.env.VERCEL_PROJECT_ID || "",
      teamId: process.env.VERCEL_ORG_ID || "",
      token: process.env.VERCEL_TOKEN || "",
    })
  : null;
async function get(path: string) {
  const url = new URL(path, origin);
  if (protectedRequest) return protectedRequest(path);
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  return {
    status: response.status,
    body: await response.text(),
    headers: {
      "cache-control": response.headers.get("cache-control") || "",
      "content-security-policy":
        response.headers.get("content-security-policy") || "",
    },
  };
}

await verifyDeployment(origin.origin, get, process.argv.includes("--backend"));
