import { checkBotId } from "botid/server";
import { keyLogin } from "./key-login.ts";
import { configuredBackendOrigin } from "../shared/backend.ts";
import type { LoginPath } from "../shared/botid-proof.ts";
import { fetchBackend } from "./backend-transport.ts";

export function botIdLogin(request: Request, path: LoginPath) {
  return keyLogin(
    request,
    path,
    {
      enabled:
        process.env.CAHIER_FRONTEND !== "cloudflare" &&
        process.env.CAHIER_BOTID_ENABLED === "true",
      secret: process.env.CAHIER_BOTID_SECRET,
      backend: configuredBackendOrigin,
      origin: process.env.PUBLIC_APP_ORIGIN,
    },
    () =>
      checkBotId({
        // An enabled deployment must never silently use the SDK's development bypass.
        developmentOptions: { isDevelopment: false },
        advancedOptions: { checkLevel: "basic" },
      }),
    fetchBackend,
  );
}
