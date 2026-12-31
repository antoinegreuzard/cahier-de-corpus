import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CORPUS_UPLOAD_LIMIT, safeCorpusPath } from "../server/corpus.ts";
import {
  accountCredentials,
  type ConnectionCredentials,
} from "./connection-epoch.ts";

export const UPLOAD_PATH = "/api/connect/upload/";
const TICKET_TTL = 60 * 60_000;

export const INVENTORY = "inventory";
const path = z.string().refine(safeCorpusPath);
export const uploadLot = (limit: number) => ({
  files: z
    .array(
      z.object({
        path,
        bytes: z.number().int().min(0).max(CORPUS_UPLOAD_LIMIT),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        mime: z.string().min(1).max(200).optional(),
      }),
    )
    .max(limit),
  remove: z.array(path).max(limit).optional(),
  complete: z.boolean().optional(),
});

// runId is INVENTORY for a ticket that may only submit a lot description.
type Ticket = { userId: string; runId: string; expiresAt: number };

// Changing a private key or the administrator account revokes outstanding
// tickets, as it does tokens.
function sign(env: ConnectionCredentials, payload: string) {
  const accounts = accountCredentials(env);
  return createHmac(
    "sha256",
    `${env.CAHIER_ADMIN_TOKEN}:${env.CAHIER_VIEWER_TOKEN}${accounts && `:${accounts}`}`,
  )
    .update(`corpus-upload:${payload}`)
    .digest();
}

export function createUploadTicket(
  env: ConnectionCredentials,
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
  env: ConnectionCredentials,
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

// Adds what the client needs to send the missing bytes of a prepared lot.
export function uploadInstructions(
  env: ConnectionCredentials & { CAHIER_BACKEND_URL: string },
  userId: string,
  result: Record<string, unknown>,
) {
  if (result.state !== "staging") return result;
  const ticket = createUploadTicket(env, userId, String(result.runId));
  const missing = result.missing as { libraryId: string }[];
  return {
    ...result,
    missing: missing.map(({ libraryId, ...file }) => ({
      ...file,
      uploadUrl: `${env.CAHIER_BACKEND_URL}${UPLOAD_PATH}${libraryId}`,
    })),
    ticket: ticket.token,
    ticketExpiresAt: ticket.expiresAt,
  };
}
