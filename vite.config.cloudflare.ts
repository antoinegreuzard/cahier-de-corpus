import { cloudflare } from "@cloudflare/vite-plugin";
import { join } from "node:path";
import vinext from "vinext";
import { defineConfig } from "vite";
import { configuredBackendOrigin } from "./shared/backend.ts";
import { previousInstallationNamespace } from "./shared/installation-names.ts";

process.env.CAHIER_FRONTEND = "cloudflare";
const backend = configuredBackendOrigin();
const publicOrigin = process.env.PUBLIC_APP_ORIGIN;
const backendService = process.env.CAHIER_BACKEND_SERVICE;
const previousNamespace = previousInstallationNamespace(
  process.env.CAHIER_PREVIOUS_NAMESPACE,
);
if (!backend.startsWith("https:") || !publicOrigin)
  throw new Error(
    "Le frontend Cloudflare requiert une origine HTTPS d’API et PUBLIC_APP_ORIGIN.",
  );

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "./backend-transport.ts",
        replacement: join(import.meta.dirname, "worker/frontend-transport.ts"),
      },
    ],
  },
  plugins: [
    vinext(),
    cloudflare({
      configPath: "wrangler.frontend.jsonc",
      config: {
        ...(backendService
          ? {
              services: [
                { binding: "CAHIER_BACKEND", service: backendService },
              ],
            }
          : {}),
        vars: {
          CAHIER_FRONTEND: "cloudflare",
          CAHIER_BACKEND_URL: backend,
          PUBLIC_APP_ORIGIN: publicOrigin,
          ...(previousNamespace
            ? { CAHIER_PREVIOUS_NAMESPACE: previousNamespace }
            : {}),
        },
      },
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
