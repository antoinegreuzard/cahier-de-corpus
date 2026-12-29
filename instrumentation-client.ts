import { initBotId } from "botid/client/core";
import { guardHistory } from "./src/history-guard.ts";

guardHistory();

if (process.env.NEXT_PUBLIC_CAHIER_BOTID_ENABLED === "true") {
  initBotId({
    protect: ["/auth/key", "/auth/admin-key"].map((path) => ({
      path,
      method: "POST",
      advancedOptions: { checkLevel: "basic" },
    })),
  });
}
