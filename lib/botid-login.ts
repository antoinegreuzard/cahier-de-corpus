import { checkBotId } from "botid/server";
import { keyLogin } from "./key-login.ts";
import type { LoginPath } from "../shared/botid-proof.ts";

export function botIdLogin(request: Request, path: LoginPath) {
  return keyLogin(
    request,
    path,
    {
      enabled: process.env.MARIA_BOTID_ENABLED === "true",
      secret: process.env.MARIA_BOTID_SECRET,
      backend: process.env.MARIA_BACKEND_URL,
      local: process.env.MARIA_LOCAL_BACKEND === "true" && !process.env.VERCEL,
      environment: process.env.VERCEL_ENV,
      origin: process.env.PUBLIC_APP_ORIGIN,
    },
    () =>
      checkBotId({
        // An enabled deployment must never silently use the SDK's development bypass.
        developmentOptions: { isDevelopment: false },
        advancedOptions: { checkLevel: "basic" },
      }),
  );
}
