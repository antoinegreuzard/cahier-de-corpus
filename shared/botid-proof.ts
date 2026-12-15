import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const BOTID_PROOF_HEADER = "x-cahier-botid-proof";
export const BOTID_PROOF_TTL = 30_000;
export type LoginPath = "/api/session" | "/api/admin/session";
export function validBotIdSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && /^[a-f0-9]{64}$/.test(secret);
}
function signature(
  secret: string,
  path: LoginPath,
  token: string,
  time: string,
  namespace = "cahier",
) {
  const digest = createHash("sha256").update(token).digest("hex");
  return createHmac("sha256", Buffer.from(secret, "hex"))
    .update(
      JSON.stringify([`${namespace}-botid-v1`, "POST", path, digest, time]),
    )
    .digest("hex");
}
export function signBotIdProof(
  secret: string,
  path: LoginPath,
  token: string,
  now = Date.now(),
) {
  if (!validBotIdSecret(secret)) throw new Error("Invalid BotID relay secret");
  const time = String(now);
  return `${time}.${signature(secret, path, token, time)}`;
}
export function verifyBotIdProof(
  secret: string,
  path: LoginPath,
  token: unknown,
  proof: string | undefined,
  now = Date.now(),
  namespace = "cahier",
) {
  if (!validBotIdSecret(secret) || typeof token !== "string" || !proof)
    return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(proof);
  if (!match) return false;
  const age = now - Number(match[1]);
  if (age < -5000 || age > BOTID_PROOF_TTL) return false;
  return timingSafeEqual(
    Buffer.from(match[2], "hex"),
    Buffer.from(signature(secret, path, token, match[1], namespace), "hex"),
  );
}
