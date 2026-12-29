import {
  createServer,
  request as sendRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from "node:http";
import { connect, isIP } from "node:net";
import {
  RELAY_CLIENT_ADDRESS_HEADER,
  RELAY_CLIENT_SIGNATURE_HEADER,
  relayIdentity,
} from "../shared/relay-identity.ts";

const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

// Connection cannot name these: dropping them would change the message itself.
const endToEnd = new Set(["content-length", "cookie", "host"]);

function withoutHopByHop(headers: IncomingHttpHeaders) {
  const excluded = new Set(hopByHop);
  const connection = headers.connection;
  if (typeof connection === "string")
    for (const value of connection.split(",")) {
      const name = value.trim().toLowerCase();
      if (!endToEnd.has(name)) excluded.add(name);
    }
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !excluded.has(name)),
  );
}

function privatePeer(address: string) {
  const normalized = address.toLowerCase().replace(/^::ffff:/, "");
  if (
    normalized === "::1" ||
    /^127\./.test(normalized) ||
    /^10\./.test(normalized) ||
    /^192\.168\./.test(normalized) ||
    /^169\.254\./.test(normalized) ||
    /^172\.(?:1[6-9]|2[0-9]|3[01])\./.test(normalized)
  )
    return true;
  return (
    /^f[cd][0-9a-f]{2}:/.test(normalized) ||
    /^fe[89ab][0-9a-f]:/.test(normalized)
  );
}

export function relayClientAddress(
  headers: IncomingHttpHeaders,
  peerAddress: string | undefined,
  trustedProxy: boolean,
) {
  const peer = peerAddress || "unknown";
  if (!trustedProxy || !privatePeer(peer)) return peer;
  const forwarded = headers["x-forwarded-for"];
  if (typeof forwarded !== "string") return peer;
  const address = forwarded.split(",").at(-1)?.trim() || "";
  return isIP(address) ? address : peer;
}

export function localRelayTarget(path: string) {
  if (!path.startsWith("/") || path.startsWith("//") || /[\s\\#]/.test(path))
    return;
  const target = URL.parse(path, "http://relay.invalid");
  if (!target) return;
  const { pathname } = target;
  return pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/feed.xml"
    ? "backend"
    : "frontend";
}

function requestHeaders(
  headers: IncomingHttpHeaders,
  address: string,
  secret: string,
  target: URL,
  backend: boolean,
) {
  const output = withoutHopByHop(headers);
  delete output[RELAY_CLIENT_ADDRESS_HEADER];
  delete output[RELAY_CLIENT_SIGNATURE_HEADER];
  delete output["x-real-ip"];
  Object.assign(output, relayIdentity(address, secret));
  output["x-forwarded-for"] = address;
  if (backend) output.host = target.host;
  // Node only frames GET, HEAD, OPTIONS and DELETE bodies when told to. Without
  // this header their bytes would be read upstream as the next request.
  if (headers["transfer-encoding"]) {
    delete output["content-length"];
    output["transfer-encoding"] = "chunked";
  }
  return output;
}

export function createLocalRelay({
  frontend,
  backend,
  secret,
  trustedProxy = false,
}: {
  frontend: string;
  backend: string;
  secret: string;
  trustedProxy?: boolean;
}): Server {
  const targets = {
    frontend: new URL(frontend),
    backend: new URL(backend),
  };
  for (const target of Object.values(targets))
    if (target.protocol !== "http:" || target.pathname !== "/")
      throw new Error(
        "Le relais local requiert des origines HTTP sans chemin.",
      );

  const options = {
    // Only Next.js accepts upgrades. Anything else stays an ordinary request, so
    // that no raw tunnel can carry requests the relay has not checked.
    shouldUpgradeCallback: (request: IncomingMessage) =>
      request.method === "GET" &&
      request.headers.upgrade?.toLowerCase() === "websocket" &&
      localRelayTarget(request.url || "") === "frontend",
  };
  const server = createServer(options, (request, response) => {
    const path = request.url || "";
    const kind = localRelayTarget(path);
    if (!kind) {
      response.writeHead(400, { connection: "close" }).end();
      return;
    }
    const coding = request.headers["transfer-encoding"];
    // Node removes the chunked framing, but not any other coding.
    if (coding && coding.toLowerCase() !== "chunked") {
      response.writeHead(501, { connection: "close" }).end();
      return;
    }
    const hasBody =
      Boolean(coding) || Number(request.headers["content-length"]) > 0;
    const target = targets[kind];
    const address = relayClientAddress(
      request.headers,
      request.socket.remoteAddress,
      trustedProxy,
    );
    let upstream: ReturnType<typeof sendRequest>;
    try {
      upstream = sendRequest(
        target,
        {
          method: request.method,
          path,
          headers: requestHeaders(
            request.headers,
            address,
            secret,
            target,
            kind === "backend",
          ),
        },
        (result) => {
          if (response.destroyed) {
            result.destroy();
            return;
          }
          response.writeHead(
            result.statusCode || 502,
            withoutHopByHop(result.headers),
          );
          result.pipe(response);
          result.on("error", () => response.destroy());
        },
      );
    } catch {
      response.writeHead(502).end("Relais local indisponible.");
      return;
    }
    upstream.on("error", () => {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end("Relais local indisponible.");
    });
    request.once("aborted", () => upstream.destroy());
    response.once("close", () => {
      if (!response.writableFinished) upstream.destroy();
    });
    // No byte leaves without a declared length: the connection is shared.
    if (hasBody) request.pipe(upstream);
    else upstream.end();
  });

  server.on("upgrade", (request, socket, head) => {
    const path = request.url || "";
    const kind = localRelayTarget(path);
    if (!kind) {
      socket.once("error", () => socket.destroy());
      socket.end(
        "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    const target = targets[kind];
    const address = relayClientAddress(
      request.headers,
      request.socket.remoteAddress,
      trustedProxy,
    );
    let headers: IncomingHttpHeaders;
    try {
      headers = requestHeaders(
        request.headers,
        address,
        secret,
        target,
        kind === "backend",
      );
    } catch {
      socket.destroy();
      return;
    }
    headers.connection = "Upgrade";
    headers.upgrade = request.headers.upgrade;
    const upstream = connect(Number(target.port || 80), target.hostname, () => {
      const lines = [`${request.method} ${path} HTTP/${request.httpVersion}`];
      for (const [name, value] of Object.entries(headers)) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value])
          lines.push(`${name}: ${item}`);
      }
      upstream.write(lines.concat("", "").join("\r\n"));
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  return server;
}

export async function availableLoopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Port local indisponible.");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}
