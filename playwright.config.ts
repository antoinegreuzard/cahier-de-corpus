import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.E2E_ADMIN_TOKEN ||= randomBytes(32).toString("hex");
process.env.E2E_VIEWER_TOKEN ||= randomBytes(32).toString("hex");
process.env.E2E_DATA_DIR ||= mkdtempSync(join(tmpdir(), "cahier-e2e-"));

const performanceSuite = process.env.E2E_SUITE === "performance";
const backend = process.env.E2E_BACKEND || "node";
const reportName = performanceSuite ? `performance-${backend}` : backend;
const baseURL = "http://127.0.0.1:3100";

export default defineConfig({
  testDir: performanceSuite ? "./tests/performance" : "./tests/browser",
  workers: 1,
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder: `playwright-report/${reportName}`,
        open: "never",
      },
    ],
  ],
  timeout: 30000,
  use: {
    baseURL,
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {},
  },
  webServer: {
    command: "node scripts/start.ts --production",
    url: `${baseURL}/`,
    reuseExistingServer: false,
    // Flush Node/Next coverage and dispose the local Worker before teardown.
    gracefulShutdown: { signal: "SIGTERM", timeout: 15000 },
    env: {
      VERCEL_ENV: "production", // Host gating still disables all collection on localhost.
      PORT: "3100",
      HOST: "127.0.0.1",
      DATA_DIR: process.env.E2E_DATA_DIR,
      CAHIER_ADMIN_TOKEN: process.env.E2E_ADMIN_TOKEN,
      CAHIER_VIEWER_TOKEN: process.env.E2E_VIEWER_TOKEN,
      PRIVATE_MODE: "true",
      LIBRARY_DIR: "",
      ...(performanceSuite
        ? {
            API_PORT: "3101",
            CAHIER_BACKEND_URL: "",
            PUBLIC_APP_ORIGIN: baseURL,
            SECURE_COOKIES: "false",
            CAHIER_BOTID_ENABLED: "false",
            CAHIER_BOTID_REQUIRED: "false",
          }
        : {}),
    },
  },
});
