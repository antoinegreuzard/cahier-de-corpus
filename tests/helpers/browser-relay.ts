// Test-only loopback proxy. Overrides reach both server rendering and browser fetches.
import { createServer } from "node:http";
import { Readable } from "node:stream";
type Override = {
  path: string;
  prefix?: boolean;
  json?: unknown;
  merge?: Record<string, unknown>;
  status?: number;
  delay?: number;
};
export async function browserRelay(
  port: number,
  upstream: number | ((path: string) => number),
) {
  let overrides: Override[] = [];
  const requests: {
    path: string;
    cookies: string[];
    authorization: boolean;
  }[] = [];
  const server = createServer(async (req, res) => {
    const path = req.url || "/";
    try {
      if (path === "/__fixtures") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        overrides = JSON.parse(Buffer.concat(chunks).toString() || "[]");
        requests.length = 0;
        res.end("ok");
        return;
      }
      if (path === "/__requests") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(requests));
        return;
      }
      requests.push({
        path,
        cookies: (req.headers.cookie || "")
          .split(";")
          .filter(Boolean)
          .map((c) => c.trim().split("=")[0]),
        authorization: !!req.headers.authorization,
      });
      const rule = overrides.find((r) =>
        r.prefix ? path.startsWith(r.path) : path === r.path,
      );
      if (rule?.delay)
        await new Promise((resolve) => setTimeout(resolve, rule.delay));
      if (rule?.json !== undefined) {
        res.statusCode = rule.status || 200;
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(rule.json));
        return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (
          value &&
          ![
            "host",
            "connection",
            "content-length",
            "transfer-encoding",
          ].includes(key)
        )
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      const response = await fetch(
        `http://127.0.0.1:${typeof upstream === "function" ? upstream(path) : upstream}${path}`,
        {
          method: req.method,
          headers,
          redirect: "manual",
          ...(req.method !== "GET" && req.method !== "HEAD"
            ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }
            : {}),
        },
      );
      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        if (
          !["content-encoding", "content-length", "transfer-encoding"].includes(
            key,
          )
        )
          res.setHeader(key, value);
      });
      if (path.startsWith("/api/page-data?") && response.ok) {
        const data = await response.json();
        const match = (path: string) =>
          overrides.find((r) =>
            r.prefix ? path.startsWith(r.path) : path === r.path,
          );
        const accessRule = match("/api/access");
        if (accessRule?.json) data.access = accessRule.json;
        if (accessRule?.merge)
          data.access = { ...data.access, ...accessRule.merge };
        if (accessRule?.status && accessRule.status !== 200) {
          res.statusCode = accessRule.status;
          res.end(JSON.stringify({ error: "Session indisponible" }));
          return;
        }
        if (!data.access?.allowed) data.seeds = {};
        for (const [seedPath, state] of Object.entries(data.seeds) as [
          string,
          { data: unknown; error: string },
        ][]) {
          const override = match(seedPath);
          if (override?.delay)
            await new Promise((resolve) => setTimeout(resolve, override.delay));
          if (override?.json !== undefined) {
            state.data = override.json;
            state.error = "";
          }
          if (override?.merge)
            state.data = { ...(state.data as object), ...override.merge };
          if (override?.status && override.status !== 200) {
            state.data = null;
            state.error = "Chargement indisponible.";
          }
        }
        res.end(JSON.stringify(data));
        return;
      }
      if (rule?.merge) {
        res.end(JSON.stringify({ ...(await response.json()), ...rule.merge }));
        return;
      }
      if (response.body)
        Readable.fromWeb(
          response.body as import("node:stream/web").ReadableStream,
        ).pipe(res);
      else res.end();
    } catch {
      res.statusCode = 502;
      res.end("Test relay unavailable");
    }
  });
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  return server;
}
