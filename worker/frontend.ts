import handler from "vinext/server/fetch-handler";
import { configuredBackendOrigin } from "../shared/backend.ts";
import { backendService } from "./frontend-transport.ts";

export default {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const service = backendService();
    if (
      service &&
      (url.pathname.startsWith("/api/") || url.pathname === "/feed.xml")
    ) {
      const target = new URL(configuredBackendOrigin());
      target.pathname = url.pathname;
      target.search = url.search;
      const upstream = new Request(target, request);
      return service.fetch(upstream, { redirect: "manual" });
    }
    return handler.fetch(request, env, ctx);
  },
};
