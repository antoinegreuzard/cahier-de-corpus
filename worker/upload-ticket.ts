import { createHmac, timingSafeEqual } from "node:crypto";

export const UPLOAD_PATH = "/api/connect/upload/";
const TICKET_TTL = 60 * 60_000;

type Keys = Pick<Env, "CAHIER_ADMIN_TOKEN" | "CAHIER_VIEWER_TOKEN">;
type Ticket = { userId: string; runId: string; expiresAt: number };

// Rotating either private key revokes outstanding tickets, as it does tokens.
function sign(env: Keys, payload: string) {
  return createHmac(
    "sha256",
    `${env.CAHIER_ADMIN_TOKEN}:${env.CAHIER_VIEWER_TOKEN}`,
  )
    .update(`corpus-upload:${payload}`)
    .digest();
}

export function createUploadTicket(
  env: Keys,
  userId: string,
  runId: string,
  now = Date.now(),
) {
  const expiresAt = now + TICKET_TTL;
  const payload = Buffer.from(
    JSON.stringify({ userId, runId, expiresAt } satisfies Ticket),
  ).toString("base64url");
  return {
    token: `${payload}.${sign(env, payload).toString("base64url")}`,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export function readUploadTicket(
  env: Keys,
  authorization: string | null,
  now = Date.now(),
): Ticket | null {
  const match = /^Bearer ([\w-]{1,1024})\.([\w-]{43})$/.exec(
    authorization || "",
  );
  if (!match) return null;
  const [, payload, signature] = match;
  if (!timingSafeEqual(Buffer.from(signature, "base64url"), sign(env, payload)))
    return null;
  const ticket = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as Ticket;
  return ticket.expiresAt > now ? ticket : null;
}
