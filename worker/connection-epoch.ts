import { createHash } from "node:crypto";
import {
  accountLoginConfig,
  type AccountEnvironment,
} from "../server/account-login.ts";

// Bump this whenever an existing OAuth scope gains materially broader powers.
// Tokens retain their original props across refreshes, so the resource-server
// epoch check forces administrators through the updated consent page.
const CONNECTION_CAPABILITY_VERSION = "2";
export type ConnectionCredentials = Pick<
  Env,
  "CAHIER_ADMIN_TOKEN" | "CAHIER_VIEWER_TOKEN"
> &
  AccountEnvironment;

// Account settings that end administrator sessions when they change. What an
// administrator granted must end with them. Empty while no account is set up,
// so existing connections remain valid.
export function accountCredentials(env: AccountEnvironment) {
  const accounts = accountLoginConfig(env);
  return accounts ? JSON.stringify(accounts) : "";
}
export function connectionEpoch(env: ConnectionCredentials) {
  const accounts = accountCredentials(env);
  return createHash("sha256")
    .update(`oauth-connection:${CONNECTION_CAPABILITY_VERSION}\0`)
    .update(env.CAHIER_ADMIN_TOKEN)
    .update("\0")
    .update(env.CAHIER_VIEWER_TOKEN)
    .update(accounts && `\0${accounts}`)
    .digest("hex");
}
