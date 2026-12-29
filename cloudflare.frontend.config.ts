import { bindings, defineConfig } from "cf/config";

// The build links this file as cloudflare.config.ts in its own directory.
// Origins and the backend service are added by vite.config.cloudflare.ts.
export default defineConfig({
  worker: {
    name: "cahier-de-corpus-frontend",
    entrypoint: "./worker/frontend.ts",
    compatibilityDate: "2026-12-15",
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: { ASSETS: bindings.assets() },
  },
});
