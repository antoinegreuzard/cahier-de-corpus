import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// The preview runs the existing Build Output, which already records the
// origins. It needs neither vinext nor the build variables.
export default defineConfig({ plugins: [cloudflare()] });
