import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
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
      types: { generate: false },
      config: (loaded) => ({
        ...loaded,
        worker: {
          ...loaded.worker,
          env: {
            ...loaded.worker.env,
            ...(backendService
              ? {
                  CAHIER_BACKEND: bindings.worker({
                    worker: backendService,
                  }),
                }
              : {}),
            CAHIER_FRONTEND: bindings.text("cloudflare"),
            CAHIER_BACKEND_URL: bindings.text(backend),
            PUBLIC_APP_ORIGIN: bindings.text(publicOrigin),
            ...(previousNamespace
              ? { CAHIER_PREVIOUS_NAMESPACE: bindings.text(previousNamespace) }
              : {}),
          },
        },
      }),
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
