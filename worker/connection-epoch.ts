import { createHash } from "node:crypto";

// Bump this whenever an existing OAuth scope gains materially broader powers.
// Tokens retain their original props across refreshes, so the resource-server
// epoch check forces administrators through the updated consent page.
const CONNECTION_CAPABILITY_VERSION = "2";
export function connectionEpoch(
  env: Pick<Env, "CAHIER_ADMIN_TOKEN" | "CAHIER_VIEWER_TOKEN">,
) {
  return createHash("sha256")
    .update(`oauth-connection:${CONNECTION_CAPABILITY_VERSION}\0`)
    .update(env.CAHIER_ADMIN_TOKEN)
    .update("\0")
    .update(env.CAHIER_VIEWER_TOKEN)
    .digest("hex");
}
