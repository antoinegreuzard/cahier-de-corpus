import { createCloud } from "../tests/helpers/cloud.mjs";
const { mf } = createCloud({
  port: Number(process.env.PORT || 3101),
  admin: process.env.E2E_ADMIN_TOKEN,
  reader: process.env.E2E_VIEWER_TOKEN,
  oauth: {
    PUBLIC_APP_ORIGIN: process.env.PUBLIC_APP_ORIGIN || "http://127.0.0.1:3100",
  },
});
await mf.ready;
console.log("Moteur Cloudflare local prêt.");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    await mf.dispose();
    process.exit(0);
  });
