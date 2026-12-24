import { backendOrigin } from "../shared/backend.ts";
import {
  BOTID_PROOF_HEADER,
  signBotIdProof,
  validBotIdSecret,
  type LoginPath,
} from "../shared/botid-proof.ts";
import { forwardRelayIdentity } from "../shared/relay-identity.ts";

type Verdict = { isBot: boolean; isHuman: boolean };
type Settings = {
  enabled: boolean;
  secret?: string;
  backend?: string | (() => string);
  local?: boolean;
  environment?: string;
  origin?: string;
};
const responseHeaders = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
function error(status: number, message: string) {
  return Response.json(
    { error: message },
    { status, headers: responseHeaders },
  );
}
// Only small JSON key submissions cross this boundary; files keep their external rewrite.
export async function keyLogin(
  request: Request,
  path: LoginPath,
  settings: Settings,
  verify: () => Promise<Verdict>,
  send: typeof fetch = fetch,
) {
  const origin = settings.origin || new URL(request.url).origin;
  if (request.headers.get("origin") !== origin)
    return error(403, "Origine refusée.");
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return error(415, "Format de requête invalide.");
  if (settings.enabled && !validBotIdSecret(settings.secret))
    return error(503, "La connexion est momentanément indisponible.");
  let token: string;
  try {
    const reader = request.body?.getReader();
    if (!reader) return error(400, "Clé invalide.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return error(413, "Requête trop volumineuse.");
      }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      typeof body?.token !== "string" ||
      !body.token ||
      body.token.length > 1024
    )
      return error(400, "Clé invalide.");
    token = body.token;
  } catch {
    return error(400, "Requête invalide.");
  }
  try {
    if (settings.enabled) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const verdict = await Promise.race([
        verify(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("BotID timeout")), 8000);
        }),
      ]).finally(() => clearTimeout(timer));
      if (verdict.isBot !== false || verdict.isHuman !== true)
        return error(
          403,
          "Vérification du navigateur refusée. Rechargez la page et réessayez.",
        );
    }
    const backend =
      typeof settings.backend === "function"
        ? settings.backend()
        : backendOrigin(settings.backend, settings.local, settings.environment);
    // Never forward caller-supplied proof, forwarding headers, or BotID/OIDC credentials.
    // The opaque local-relay pair is copied; the backend authenticates its signature.
    const headers = new Headers({
      "content-type": "application/json",
      origin,
    });
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    forwardRelayIdentity(request.headers, headers);
    if (settings.enabled)
      headers.set(
        BOTID_PROOF_HEADER,
        signBotIdProof(settings.secret!, path, token),
      );
    const result = await send(new URL(path, backend), {
      method: "POST",
      headers,
      body: JSON.stringify({ token }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const output = new Headers(responseHeaders);
    output.set(
      "Content-Type",
      result.headers.get("content-type") || "application/json",
    );
    for (const cookie of result.headers.getSetCookie())
      output.append("Set-Cookie", cookie);
    return new Response(result.body, {
      status: result.status,
      headers: output,
    });
  } catch {
    return error(
      503,
      "La connexion est momentanément indisponible. Réessayez.",
    );
  }
}
