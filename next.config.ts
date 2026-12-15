import type { NextConfig } from "next";
import { withBotId } from "botid/next/config";
import { configuredBackendOrigin } from "./shared/backend.ts";
const backend = configuredBackendOrigin();
const cloudflareFrontend = process.env.CAHIER_FRONTEND === "cloudflare";
const coverage = process.env.CAHIER_COVERAGE === "true";
if (coverage && process.env.VERCEL)
  throw new Error(
    "Les sources de couverture ne doivent jamais être déployées.",
  );
const config: NextConfig = {
  env: {
    NEXT_PUBLIC_CAHIER_APP_ORIGIN: process.env.PUBLIC_APP_ORIGIN || "",
    NEXT_PUBLIC_CAHIER_LINK_ORIGINS:
      process.env.NEXT_PUBLIC_CAHIER_LINK_ORIGINS || "",
    NEXT_PUBLIC_CAHIER_BOTID_ENABLED:
      !cloudflareFrontend && process.env.CAHIER_BOTID_ENABLED === "true"
        ? "true"
        : "false",
  },
  poweredByHeader: false,
  reactStrictMode: true,
  ...(coverage
    ? {
        productionBrowserSourceMaps: true,
        experimental: { serverSourceMaps: true },
      }
    : {}),
  async rewrites() {
    // External routing relay: files never enter a Next route handler/function.
    return {
      beforeFiles: [
        { source: "/api/:path*", destination: `${backend}/api/:path*` },
        { source: "/feed.xml", destination: `${backend}/feed.xml` },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};
export default cloudflareFrontend ? config : withBotId(config);
