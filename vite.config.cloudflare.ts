import { cloudflare } from "@cloudflare/vite-plugin";
import vinext from "vinext";
import { defineConfig } from "vite";
import { configuredBackendOrigin } from "./shared/backend.ts";

process.env.CAHIER_FRONTEND = "cloudflare";
const backend = configuredBackendOrigin();
const publicOrigin = process.env.PUBLIC_APP_ORIGIN;
if (!backend.startsWith("https:") || !publicOrigin)
  throw new Error(
    "Le frontend Cloudflare requiert une origine HTTPS d’API et PUBLIC_APP_ORIGIN.",
  );

export default defineConfig({
  plugins: [
    vinext(),
    cloudflare({
      configPath: "wrangler.frontend.jsonc",
      config: {
        vars: {
          CAHIER_FRONTEND: "cloudflare",
          CAHIER_BACKEND_URL: backend,
          PUBLIC_APP_ORIGIN: publicOrigin,
        },
      },
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
